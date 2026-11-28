import { readArtifacts, parseArtifacts, resolveArtifactTargets } from './artifacts.js';
import { CodedError } from './errors.js';
import * as G from './gating.js';
import { newProtocolId, newRunId } from './ids.js';
import { HUMAN, PLUGIN, actorRecord, isAssigned, requireConductor, requireSession } from './identity.js';
import * as L from './limits.js';
import { withLock } from './mutex.js';
import { commandTimeout, executeCheck, resolveCommandTarget } from './runner.js';
import { checkParamTree, checkParams, paramEnv, resolveChildParams, substitute } from './params.js';
import { messageTitle } from './sanitize.js';
import { appendTrail, dropOutputTails } from './trail.js';
import { subprotocolRefs, validateProtocol } from './validate.js';

// Every operation on protocols and runs. Mutations run inside the store lock on a
// transaction of cloned runs that is written only when the whole operation
// succeeds; a refusal leaves no trace. Long cc calls (artifact reads, command
// execs) run outside the lock and state is re-checked inside it before applying.
// Every committed change is announced on `events` as
// 'change' {type: 'protocol'|'run', id, deleted?}.

const refuse = (code, message, details) => { throw new CodedError(code, message, details); };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- argument checks (INVALID_ARGUMENT) ----
function reqText(v, name, max) {
  if (typeof v !== 'string' || v.trim() === '') refuse('INVALID_ARGUMENT', `${name} is required (non-empty string)`);
  if (v.length > max) refuse('INVALID_ARGUMENT', `${name} must be at most ${max} characters`);
  return v;
}
function optText(v, name, max) {
  if (v === undefined || v === null) return undefined;
  return reqText(v, name, max);
}
function optName(v, name) {
  if (v === undefined || v === null) return null;
  return reqText(v, name, L.TITLE_MAX_CHARS);
}
function optBool(v, name) {
  if (v === undefined || v === null) return false;
  if (typeof v !== 'boolean') refuse('INVALID_ARGUMENT', `${name} must be a boolean`);
  return v;
}
function optId(v, name) {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v === '') refuse('INVALID_ARGUMENT', `${name} must be a non-empty string`);
  return v;
}
function oneOf(v, name, values) {
  if (!values.includes(v)) refuse('INVALID_ARGUMENT', `${name} must be one of ${values.join(', ')}`);
  return v;
}

export function createEngine({ store, cc, notifier, events, now = Date.now, checkWaitMs = L.CHECK_WAIT_MS }) {
  const iso = () => new Date(now()).toISOString();
  const lock = (fn) => withLock(store.dataDir, fn);
  const inflight = new Set();

  // ---- transactions ----
  function openTx() {
    const runs = new Map(); // id → {run, before}
    const deleted = new Set();
    const tx = {
      run(id) {
        if (deleted.has(id)) return null;
        if (!runs.has(id)) {
          const stored = store.getRun(id);
          if (!stored) return null;
          runs.set(id, { run: structuredClone(stored), before: JSON.stringify(stored) });
        }
        return runs.get(id).run;
      },
      add(run) { runs.set(run.id, { run, before: null }); },
      remove(id) { runs.delete(id); deleted.add(id); },
      commit() {
        const changed = [];
        for (const { run, before } of runs.values()) {
          if (before !== null && JSON.stringify(run) === before) continue;
          store.putRun(run);
          changed.push({ type: 'run', id: run.id });
        }
        for (const id of deleted) {
          store.deleteRun(id);
          changed.push({ type: 'run', id, deleted: true });
        }
        return changed;
      },
    };
    return tx;
  }

  async function mutate(fn) {
    const { out, changed } = await lock(() => {
      const tx = openTx();
      const result = fn(tx);
      return { out: result, changed: tx.commit() };
    });
    for (const c of changed) events.emit('change', c);
    return out;
  }

  const rootOf = (tx, run) => {
    let r = run;
    while (r.parent) r = tx.run(r.parent.runId);
    return r;
  };

  // ---- step helpers ----
  function locate(tx, runId, stepId) {
    const run = typeof runId === 'string' ? tx.run(runId) : null;
    if (!run) refuse('RUN_UNKNOWN', `no run '${runId}'`);
    const ent = typeof stepId === 'string' ? G.stepIndex(run).get(stepId) : undefined;
    if (!ent) refuse('STEP_UNKNOWN', `run ${run.id} has no step '${stepId}'`);
    return { run, def: ent.def, phase: ent.phase, st: run.steps[stepId] };
  }
  function locateItem(c, itemId) {
    if (itemId === undefined) return null;
    if (c.def.type !== 'checklist') refuse('WRONG_STEP_TYPE', `itemId applies to checklist steps; '${c.def.id}' is a ${c.def.type} step`);
    if (!Object.hasOwn(c.st.items, itemId)) refuse('ITEM_UNKNOWN', `step '${c.def.id}' has no item '${itemId}'`);
    return c.st.items[itemId];
  }
  const humanDecision = (def) => def.type === 'decision' && def.decision.decider === 'human';
  const requireNotHuman = (c, actor) => {
    if (actor.kind === 'human') return;
    if (c.def.type === 'human') refuse('HUMAN_ONLY', `step '${c.def.id}' is signed off by a human in the Code Protocol page`);
    if (humanDecision(c.def)) refuse('HUMAN_ONLY', `decision '${c.def.id}' is decided by a human in the Code Protocol page`);
  };
  // The option a decision submission names: required on a decision step, refused on any other.
  const requireOption = (c, option) => {
    if (c.def.type !== 'decision') {
      if (option !== undefined) refuse('WRONG_STEP_TYPE', `option applies to decision steps; '${c.def.id}' is a ${c.def.type} step`);
      return;
    }
    if (option === undefined) refuse('INVALID_ARGUMENT', 'option is required for a decision step');
    if (!c.def.decision.options.some((o) => o.id === option)) {
      refuse('OPTION_UNKNOWN', `decision '${c.def.id}' has no option '${option}'; its options are ${c.def.decision.options.map((o) => o.id).join(', ')}`, { options: c.def.decision.options.map((o) => o.id) });
    }
  };
  // A conditional step applies only once its decision picked one of its options.
  const requireNotSkipped = (c, cond = G.conditionOf(c.run, c.def.id)) => {
    if (cond?.state === 'skipped') refuse('STEP_SKIPPED', `step '${c.def.id}' does not apply: decision '${cond.decisionId}' chose '${cond.option}'`, { decisionId: cond.decisionId, option: cond.option });
  };
  const requireApplies = (c) => {
    const cond = G.conditionOf(c.run, c.def.id);
    requireNotSkipped(c, cond);
    if (cond?.state === 'pending') refuse('CONDITION_PENDING', `step '${c.def.id}' waits on decision '${cond.decisionId}'`, { decisionId: cond.decisionId });
  };
  const requireAssigned = (tx, run, actor) => {
    const root = rootOf(tx, run);
    if (!isAssigned(root, actor)) {
      refuse('NOT_ASSIGNED_CONDUCTOR', root.conductorSessionId
        ? `only the run's assigned conductor (${root.conductorSessionId}) may do this`
        : 'only the run\'s assigned conductor may do this, and the run has none: claim_run first');
    }
  };
  // Begin work: an open step that does not apply (yet), or in a locked phase, cannot start.
  const gateBegin = (c) => {
    if (c.st.status !== 'open') return;
    requireApplies(c);
    if (G.phaseLocked(c.run, c.phase)) refuse('PHASE_LOCKED', `phase '${c.run.definition.phases[c.phase].id}' is locked until every step of the previous phases is done`);
  };
  // Complete: phase unlocked and every dependency done.
  const gateComplete = (c) => {
    if (G.phaseLocked(c.run, c.phase)) refuse('PHASE_LOCKED', `phase '${c.run.definition.phases[c.phase].id}' is locked until every step of the previous phases is done`);
    const pending = G.pendingDeps(c.run, c.def);
    if (pending.length > 0) refuse('DEPS_INCOMPLETE', `step '${c.def.id}' cannot complete before ${pending.join(', ')}`, { pending });
  };
  const canComplete = (run, phase, def) => !G.phaseLocked(run, phase) && G.depsDone(run, def);

  const trail = (st, actor, event, payload = {}) => appendTrail(st, { at: iso(), actor: actorRecord(actor), event, ...payload });
  function markStarted(st, actor) {
    if (st.status !== 'open') return;
    st.status = 'in-progress';
    trail(st, actor, 'started');
  }
  function complete(st, submission, actor, event) {
    st.signoff = { ...submission, acceptedBy: actorRecord(actor), acceptedAt: iso() };
    st.submission = null;
    st.status = 'done';
    trail(st, actor, event, { submission: st.signoff });
  }
  // `option`: a decision's chosen option id, carried into its sign-off.
  const makeSubmission = (proof, artifacts, actor, option) => ({ proof, artifacts, ...(option !== undefined ? { option } : {}), submittedBy: actorRecord(actor), submittedAt: iso() });
  // Before a submission or sign-off is cleared (reopen, reject, quorum auto-reject),
  // its one full copy moves to `holder.lastCleared` (a step or a checklist item),
  // replacing the previous one: evidence survives, storage stays bounded.
  function keepCleared(holder, submission, event, actor) {
    if (submission) holder.lastCleared = { event, at: iso(), by: actorRecord(actor), submission };
  }

  // ---- reopen cascade ----
  function reopenStep(run, stepId, reason, actor, cascadeFrom) {
    const st = run.steps[stepId];
    trail(st, actor, 'reopened', { reason, ...(cascadeFrom ? { cascadeFrom } : {}), signoff: st.signoff });
    keepCleared(st, st.signoff ?? st.submission, 'reopened', actor);
    st.status = 'in-progress';
    st.signoff = null;
    st.submission = null;
    if (st.attestations) st.attestations = [];
    if ('check' in st) st.check = null;
  }
  function reopenWithCascade(run, stepId, reason, actor) {
    reopenStep(run, stepId, reason, actor);
    for (const dep of G.dependentsClosure(run, stepId)) {
      if (run.steps[dep].status === 'done') reopenStep(run, dep, `dependency ${stepId} reopened`, actor, stepId);
    }
  }

  // ---- settle: derived transitions to a fixed point, then parent propagation ----
  function settle(tx, run) {
    let changed = true;
    while (changed) {
      changed = false;
      run.definition.phases.forEach((ph, phase) => {
        for (const def of ph.steps) {
          const st = run.steps[def.id];
          if (st.status === 'done' || !canComplete(run, phase, def)) continue;
          if (def.type === 'quorum' && st.status === 'proof-submitted') {
            const t = G.quorumTally(st.attestations, def.quorum);
            if (!t.met) continue;
            complete(st, { ...st.submission, proof: `${st.submission.proof}\n\n[quorum met: ${t.approvals} of ${def.quorum.required} approvals]` }, PLUGIN, 'done');
            changed = true;
          } else if (def.type === 'subprotocol' && st.childRunId) {
            const child = tx.run(st.childRunId);
            if (child?.status !== 'done') continue;
            complete(st, makeSubmission(`child run ${child.id} is done`, [], PLUGIN), PLUGIN, 'done');
            changed = true;
          }
        }
      });
    }
    const done = G.runDone(run);
    const status = done ? 'done' : 'active';
    if (status === run.status) return;
    run.status = status;
    run.completedAt = done ? iso() : null;
    if (!run.parent) return;
    const parent = tx.run(run.parent.runId);
    if (!parent) return;
    if (!done && parent.steps[run.parent.stepId].status === 'done') {
      reopenWithCascade(parent, run.parent.stepId, `child run ${run.id} reopened`, PLUGIN);
    }
    settle(tx, parent);
  }

  // ---- run construction ----
  function snapshotDefinitions(rootId) {
    const defs = {};
    const visit = (id) => {
      if (defs[id]) return;
      const p = store.getProtocol(id);
      defs[id] = { name: p.name, revision: p.revision, params: structuredClone(p.params), phases: structuredClone(p.phases) };
      for (const ref of subprotocolRefs(p.phases)) visit(ref);
    };
    visit(rootId);
    return defs;
  }
  function initialSteps(definition) {
    const steps = {};
    for (const ph of definition.phases) {
      for (const def of ph.steps) {
        const st = { status: 'open', submission: null, signoff: null, lastCleared: null };
        if (def.type === 'checklist') st.items = Object.fromEntries(def.items.map((i) => [i.id, { status: 'open', submission: null, lastCleared: null }]));
        if (def.type === 'quorum') st.attestations = [];
        if (def.type === 'command') st.check = null;
        if (def.type === 'subprotocol') st.childRunId = null;
        st.trail = [];
        steps[def.id] = st;
      }
    }
    return steps;
  }
  function newRun({ protocolId, definitions, params, title, project, worktree, conductorSessionId, parent, actor }) {
    const definition = definitions[protocolId];
    return {
      id: newRunId(),
      title,
      protocolId,
      protocolName: definition.name,
      params,
      definition: { revision: definition.revision, phases: structuredClone(definition.phases) },
      definitions: structuredClone(definitions),
      status: 'active',
      completedAt: null,
      conductorSessionId,
      project,
      worktree,
      parent,
      createdAt: iso(),
      createdBy: actorRecord(actor),
      steps: initialSteps(definition),
    };
  }

  // ---- protocols ----
  function protocolBody(body) {
    if (!isObj(body)) refuse('INVALID_ARGUMENT', 'the request body must be a JSON object');
    return { name: body.name, description: body.description, params: body.params, phases: body.phases };
  }
  const emitProtocol = (id, deleted) => events.emit('change', { type: 'protocol', id, ...(deleted ? { deleted: true } : {}) });
  const getProtocolOrRefuse = (id) => store.getProtocol(id) ?? refuse('PROTOCOL_UNKNOWN', `no protocol '${id}'`);

  const engine = {
    events,

    listProtocols: () => [...store.protocols().values()].map((p) => structuredClone(p)),
    getProtocol: (id) => structuredClone(getProtocolOrRefuse(id)),

    async createProtocol(body) {
      const p = await lock(() => {
        const def = validateProtocol(protocolBody(body), { protocols: store.protocols() });
        const at = iso();
        const rec = { id: newProtocolId(), ...def, revision: 1, createdAt: at, updatedAt: at };
        store.putProtocol(rec);
        return rec;
      });
      emitProtocol(p.id);
      return structuredClone(p);
    },

    async updateProtocol(id, body) {
      const p = await lock(() => {
        const cur = getProtocolOrRefuse(id);
        const b = protocolBody(body);
        if (!Number.isInteger(body.revision)) refuse('INVALID_ARGUMENT', 'revision (the revision you edited) is required');
        if (body.revision !== cur.revision) {
          refuse('REVISION_CONFLICT', `protocol ${id} is at revision ${cur.revision}, not ${body.revision}: reload and reapply your edit`, { revision: cur.revision });
        }
        const def = validateProtocol(b, { protocols: store.protocols(), selfId: id });
        const rec = { ...cur, ...def, revision: cur.revision + 1, updatedAt: iso() };
        store.putProtocol(rec);
        return rec;
      });
      emitProtocol(p.id);
      return structuredClone(p);
    },

    async deleteProtocol(id) {
      await lock(() => {
        getProtocolOrRefuse(id);
        const usedBy = [...store.protocols().values()].filter((p) => p.id !== id && subprotocolRefs(p.phases).has(id)).map((p) => p.id);
        if (usedBy.length > 0) refuse('PROTOCOL_IN_USE', `protocol ${id} is a sub-protocol of ${usedBy.join(', ')}`, { usedBy });
        store.deleteProtocol(id);
      });
      emitProtocol(id, true);
    },

    // ---- run reads ----
    // Raw stored runs, for views (callers must not mutate them).
    peekRun: (id) => store.getRun(id),
    rootOf: (run) => {
      let r = run;
      while (r?.parent) r = store.getRun(r.parent.runId);
      return r;
    },
    listRuns(status = 'active') {
      oneOf(status, 'status', ['active', 'done', 'all']);
      return [...store.runs().values()]
        .filter((r) => status === 'all' || r.status === status)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    },
    getRun(id) {
      return store.getRun(id) ?? refuse('RUN_UNKNOWN', `no run '${id}'`);
    },
    getStep(runId, stepId) {
      const run = engine.getRun(runId);
      if (!G.stepIndex(run).has(stepId)) refuse('STEP_UNKNOWN', `run ${run.id} has no step '${stepId}'`);
      return run;
    },

    // ---- run lifecycle ----
    async startRun(args, actor) {
      requireSession(actor);
      if (actor.kind !== 'human') requireConductor(actor);
      const a = args ?? {};
      const protocolId = a.protocolId;
      return mutate((tx) => {
        if (typeof protocolId !== 'string' || !store.getProtocol(protocolId)) refuse('PROTOCOL_UNKNOWN', `no protocol '${protocolId}'`);
        const title = optText(a.title, 'title', L.TITLE_MAX_CHARS) ?? store.getProtocol(protocolId).name;
        const project = optName(a.project, 'project');
        const worktree = optName(a.worktree, 'worktree');
        if (worktree && !project) refuse('INVALID_ARGUMENT', 'worktree needs a project');
        const conductorSessionId = actor.kind === 'conductor' ? actor.sessionId : optName(a.conductorSessionId, 'conductorSessionId');
        const definitions = snapshotDefinitions(protocolId);
        const params = checkParams(definitions[protocolId].params, a.params);
        checkParamTree(definitions, protocolId, params);
        const run = newRun({
          protocolId, definitions, params, title, project, worktree,
          conductorSessionId, parent: null, actor,
        });
        tx.add(run);
        return run.id;
      });
    },

    async claimRun(runId, args, actor) {
      requireSession(actor);
      requireConductor(actor);
      const force = optBool(args?.force, 'force');
      const id = await mutate((tx) => {
        const run = tx.run(runId) ?? refuse('RUN_UNKNOWN', `no run '${runId}'`);
        const root = rootOf(tx, run);
        if (root.conductorSessionId && root.conductorSessionId !== actor.sessionId && !force) {
          refuse('ASSIGNED_ELSEWHERE', `run ${root.id} is assigned to conductor ${root.conductorSessionId}; pass force:true to take it over`, { conductorSessionId: root.conductorSessionId });
        }
        root.conductorSessionId = actor.sessionId;
        return run.id;
      });
      notifier.kick();
      return id;
    },

    // HTTP: edit a run's title/target, assign or clear the tree's conductor.
    async patchRun(runId, fields) {
      if (!isObj(fields)) refuse('INVALID_ARGUMENT', 'the request body must be a JSON object');
      const allowed = ['title', 'project', 'worktree', 'conductorSessionId'];
      const keys = Object.keys(fields);
      const bad = keys.filter((k) => !allowed.includes(k));
      if (bad.length > 0 || keys.length === 0) refuse('INVALID_ARGUMENT', `give any of ${allowed.join(', ')}${bad.length ? ` (unknown: ${bad.join(', ')})` : ''}`);
      const id = await mutate((tx) => {
        const run = tx.run(runId) ?? refuse('RUN_UNKNOWN', `no run '${runId}'`);
        if ('title' in fields) run.title = reqText(fields.title, 'title', L.TITLE_MAX_CHARS);
        if ('project' in fields) run.project = optName(fields.project, 'project');
        if ('worktree' in fields) run.worktree = optName(fields.worktree, 'worktree');
        if (run.worktree && !run.project) refuse('INVALID_ARGUMENT', 'worktree needs a project');
        if ('conductorSessionId' in fields) rootOf(tx, run).conductorSessionId = optName(fields.conductorSessionId, 'conductorSessionId');
        return run.id;
      });
      if ('conductorSessionId' in fields) notifier.kick();
      return id;
    },

    async deleteRun(runId) {
      await mutate((tx) => {
        const run = tx.run(runId) ?? refuse('RUN_UNKNOWN', `no run '${runId}'`);
        if (run.parent) refuse('CHILD_RUN', `run ${run.id} is a sub-protocol run of ${run.parent.runId}; delete the root run`, { parent: run.parent });
        const doomed = [run.id];
        for (let i = 0; i < doomed.length; i++) {
          for (const r of store.runs().values()) if (r.parent?.runId === doomed[i]) doomed.push(r.id);
        }
        for (const id of doomed) tx.remove(id);
        notifier.dropRuns(doomed);
      });
    },

    // ---- step operations ----
    async startStep(runId, stepId, actor) {
      requireSession(actor);
      return mutate((tx) => {
        const c = locate(tx, runId, stepId);
        gateBegin(c);
        if (c.st.status !== 'open') refuse('INVALID_TRANSITION', `step '${stepId}' is ${c.st.status}, not open`, { status: c.st.status });
        markStarted(c.st, actor);
        if (c.def.type === 'subprotocol') {
          const defs = c.run.definitions;
          let params;
          try {
            params = checkParams(defs[c.def.protocolId].params, resolveChildParams(c.def.params, c.run.params));
          } catch (e) {
            if (e instanceof CodedError) refuse(e.code, `sub-protocol step '${stepId}': ${e.message}`, { ...e.details, via: [stepId] });
            throw e;
          }
          const child = newRun({
            protocolId: c.def.protocolId, definitions: defs, params,
            title: `${c.run.title} › ${substitute(c.def.title, c.run.params)}`, project: c.run.project, worktree: c.run.worktree,
            conductorSessionId: null, parent: { runId: c.run.id, stepId }, actor,
          });
          tx.add(child);
          c.st.childRunId = child.id;
          trail(c.st, actor, 'child-run-started', { childRunId: child.id });
        }
        settle(tx, c.run);
        return { runId: c.run.id, stepId };
      });
    },

    async submitProof(runId, stepId, args, actor) {
      requireSession(actor);
      const a = args ?? {};
      const proof = reqText(a.proof, 'proof', L.PROOF_MAX_CHARS);
      const accept = optBool(a.accept, 'accept');
      const itemId = optId(a.itemId, 'itemId');
      const option = optId(a.option, 'option');
      const guard = (tx) => {
        const c = locate(tx, runId, stepId);
        requireNotHuman(c, actor);
        if (c.def.type === 'command') refuse('WRONG_STEP_TYPE', `step '${stepId}' is a command check: run_check proves it`);
        if (c.def.type === 'subprotocol') refuse('DERIVED_STEP', `step '${stepId}' completes when its sub-protocol run is done`);
        const item = locateItem(c, itemId);
        requireOption(c, option);
        gateBegin(c);
        if (c.st.status === 'proof-submitted' || c.st.status === 'done') refuse('INVALID_TRANSITION', `step '${stepId}' is ${c.st.status}`, { status: c.st.status });
        if (item && item.status !== 'open') refuse('INVALID_TRANSITION', `item '${itemId}' is ${item.status}`, { status: item.status, itemId });
        if (c.def.type === 'checklist' && !item) {
          const pending = c.def.items.filter((i) => c.st.items[i.id].status !== 'accepted').map((i) => i.id);
          if (pending.length > 0) refuse('CHECKLIST_INCOMPLETE', `every item needs accepted proof before the final sign-off; pending: ${pending.join(', ')}`, { pending });
        }
        if (c.def.artifactsRequired && !(Array.isArray(a.artifacts) && a.artifacts.length > 0)) refuse('ARTIFACTS_REQUIRED', `step '${stepId}' requires at least one artifact with its proof`);
        const parsed = parseArtifacts(a.artifacts);
        if (accept) {
          requireAssigned(tx, c.run, actor);
          if (c.def.type === 'quorum') refuse('WRONG_STEP_TYPE', `a quorum step is completed by worker attestations, not accept`);
          if (!item) gateComplete(c);
        }
        const privileged = isAssigned(rootOf(tx, c.run), actor);
        return { c, item, targets: resolveArtifactTargets(parsed, c.run, { privileged }) };
      };
      const pre = await lock(() => guard(openTx()));
      const artifacts = await readArtifacts(cc, pre.targets, iso);
      return mutate((tx) => {
        const { c, item } = guard(tx);
        markStarted(c.st, actor);
        const sub = makeSubmission(proof, artifacts, actor, option);
        if (item) {
          item.status = 'proof-submitted';
          item.submission = sub;
          trail(c.st, actor, 'submitted', { itemId, submission: sub });
          if (accept) {
            item.status = 'accepted';
            item.submission = { ...sub, acceptedBy: actorRecord(actor), acceptedAt: iso() };
            trail(c.st, actor, 'accepted', { itemId, submission: item.submission });
          }
        } else {
          c.st.status = 'proof-submitted';
          c.st.submission = sub;
          if (c.st.attestations) c.st.attestations = [];
          trail(c.st, actor, 'submitted', { submission: sub });
          if (accept) complete(c.st, sub, actor, 'signed-off');
        }
        settle(tx, c.run);
        return { runId: c.run.id, stepId };
      });
    },

    async reviewProof(runId, stepId, args, actor) {
      requireSession(actor);
      const a = args ?? {};
      const verdict = oneOf(a.verdict, 'verdict', ['accept', 'reject']);
      const itemId = optId(a.itemId, 'itemId');
      return mutate((tx) => {
        const c = locate(tx, runId, stepId);
        requireNotHuman(c, actor);
        requireAssigned(tx, c.run, actor);
        const item = locateItem(c, itemId);
        if (item ? item.status !== 'proof-submitted' : c.st.status !== 'proof-submitted') {
          refuse('NO_PENDING_PROOF', item ? `item '${itemId}' has no pending proof (${item.status})` : `step '${stepId}' has no pending proof (${c.st.status})`);
        }
        if (verdict === 'reject') {
          const reason = reqText(a.reason, 'reason', L.REASON_MAX_CHARS);
          if (item) {
            trail(c.st, actor, 'rejected', { itemId, reason, submission: item.submission });
            keepCleared(item, item.submission, 'rejected', actor);
            item.status = 'open';
            item.submission = null;
          } else {
            trail(c.st, actor, 'rejected', { reason, submission: c.st.submission });
            keepCleared(c.st, c.st.submission, 'rejected', actor);
            c.st.status = 'in-progress';
            c.st.submission = null;
            if (c.st.attestations) c.st.attestations = [];
          }
        } else if (item) {
          item.status = 'accepted';
          item.submission = { ...item.submission, acceptedBy: actorRecord(actor), acceptedAt: iso() };
          trail(c.st, actor, 'accepted', { itemId, submission: item.submission });
        } else {
          if (c.def.type === 'quorum') refuse('WRONG_STEP_TYPE', 'a quorum step is completed by worker attestations; you may only reject it');
          gateComplete(c);
          complete(c.st, c.st.submission, actor, 'accepted');
        }
        settle(tx, c.run);
        return { runId: c.run.id, stepId };
      });
    },

    async attest(runId, stepId, args, actor) {
      requireSession(actor);
      const a = args ?? {};
      const verdict = oneOf(a.verdict, 'verdict', ['approve', 'object']);
      const note = optText(a.note, 'note', L.REASON_MAX_CHARS) ?? null;
      return mutate((tx) => {
        const c = locate(tx, runId, stepId);
        requireNotHuman(c, actor);
        if (actor.kind !== 'worker') refuse('NOT_WORKER', 'only worker sessions attest; conductors and humans never do');
        if (c.def.type !== 'quorum') refuse('WRONG_STEP_TYPE', `step '${stepId}' is a ${c.def.type} step, not a quorum step`);
        if (c.st.status !== 'proof-submitted') refuse('NO_PENDING_PROOF', `step '${stepId}' has no pending proof (${c.st.status})`);
        if (c.st.submission.submittedBy.sessionId === actor.sessionId) refuse('SUBMITTER_CANNOT_ATTEST', 'the session that submitted the proof cannot attest to it');
        if (c.st.attestations.some((x) => x.actor.sessionId === actor.sessionId)) refuse('ALREADY_ATTESTED', 'you already gave your verdict on this proof');
        if (c.st.attestations.length >= c.def.quorum.of) refuse('QUORUM_CLOSED', `all ${c.def.quorum.of} verdicts this quorum counts are in`);
        const att = { actor: actorRecord(actor), verdict, note, at: iso() };
        c.st.attestations.push(att);
        trail(c.st, actor, 'attested', { verdict, note });
        const t = G.quorumTally(c.st.attestations, c.def.quorum);
        if (!t.met && t.failed) {
          trail(c.st, PLUGIN, 'quorum-failed', {
            reason: `${t.objections} objections: ${c.def.quorum.required} of ${c.def.quorum.of} approvals can no longer be reached`,
            submission: c.st.submission, attestations: c.st.attestations,
          });
          keepCleared(c.st, c.st.submission, 'quorum-failed', PLUGIN);
          c.st.status = 'in-progress';
          c.st.submission = null;
          c.st.attestations = [];
        }
        settle(tx, c.run);
        return { runId: c.run.id, stepId };
      });
    },

    async reopen(runId, stepId, args, actor) {
      requireSession(actor);
      const a = args ?? {};
      const itemId = optId(a.itemId, 'itemId');
      return mutate((tx) => {
        const c = locate(tx, runId, stepId);
        if (actor.kind !== 'human') requireAssigned(tx, c.run, actor);
        if (c.def.type === 'subprotocol') refuse('DERIVED_STEP', `step '${stepId}' follows its sub-protocol run ${c.st.childRunId ?? ''}: reopen a step inside that run`);
        requireNotSkipped(c);
        if (c.def.type === 'decision' && c.st.status === 'done') refuse('DECISION_FINAL', `decision '${stepId}' is final: a done decision cannot be reopened`);
        const item = locateItem(c, itemId);
        if (item ? item.status !== 'accepted' : c.st.status !== 'done') {
          const status = item ? item.status : c.st.status;
          refuse('INVALID_TRANSITION', item ? `item '${itemId}' is ${status}, not accepted` : `step '${stepId}' is ${status}, not done`, item ? { status, itemId } : { status });
        }
        const reason = reqText(a.reason, 'reason', L.REASON_MAX_CHARS);
        if (item) {
          trail(c.st, actor, 'reopened', { itemId, reason, submission: item.submission });
          keepCleared(item, item.submission, 'reopened', actor);
          item.status = 'open';
          item.submission = null;
          if (c.st.status === 'proof-submitted') {
            trail(c.st, actor, 'rejected', { reason: `item ${itemId} reopened`, submission: c.st.submission });
            keepCleared(c.st, c.st.submission, 'rejected', actor);
            c.st.status = 'in-progress';
            c.st.submission = null;
          } else if (c.st.status === 'done') {
            reopenWithCascade(c.run, stepId, reason, actor);
          }
        } else {
          reopenWithCascade(c.run, stepId, reason, actor);
        }
        settle(tx, c.run);
        return { runId: c.run.id, stepId };
      });
    },

    // HTTP only: a human signs off a human step, or records a human-decided
    // decision (`option`, with `proof` as the justification).
    async humanSignoff(runId, stepId, args, actor = HUMAN) {
      if (actor.kind !== 'human') refuse('HUMAN_ONLY', 'only a human signs off a human step');
      const a = isObj(args) ? args : {};
      const proof = reqText(a.proof, 'proof', L.PROOF_MAX_CHARS);
      const option = optId(a.option, 'option');
      const guard = (tx) => {
        const c = locate(tx, runId, stepId);
        if (c.def.type !== 'human' && !humanDecision(c.def)) {
          refuse('WRONG_STEP_TYPE', c.def.type === 'decision'
            ? `decision '${stepId}' is decided by a worker over MCP, not in the page`
            : `step '${stepId}' is a ${c.def.type} step, not a human sign-off`);
        }
        requireOption(c, option);
        if (c.st.status === 'done') refuse('INVALID_TRANSITION', `step '${stepId}' is already done`, { status: 'done' });
        gateBegin(c);
        gateComplete(c);
        if (c.def.artifactsRequired && !(Array.isArray(a.artifacts) && a.artifacts.length > 0)) refuse('ARTIFACTS_REQUIRED', `step '${stepId}' requires at least one artifact with its proof`);
        return { c, targets: resolveArtifactTargets(parseArtifacts(a.artifacts), c.run, { privileged: true }) };
      };
      const pre = await lock(() => guard(openTx()));
      const artifacts = await readArtifacts(cc, pre.targets, iso);
      const out = await mutate((tx) => {
        const { c } = guard(tx);
        markStarted(c.st, actor);
        complete(c.st, makeSubmission(proof, artifacts, actor, option), actor, 'signed-off');
        settle(tx, c.run);
        const tail = c.run.status === 'done' ? '; the run is now done' : '';
        const where = `"${messageTitle(substitute(c.def.title, c.run.params))}" in run "${messageTitle(c.run.title)}" (${c.run.id})`;
        const text = c.def.type === 'decision'
          ? `[code-protocol] A human decided ${where}: "${messageTitle(substitute(c.def.decision.options.find((o) => o.id === option).label, c.run.params))}"${tail}. Read it with code-protocol__get_run.`
          : `[code-protocol] A human signed off step ${where}${tail}. Read it with code-protocol__get_run.`;
        notifier.enqueue(c.run.id, stepId, text);
        return { runId: c.run.id, stepId };
      });
      notifier.kick();
      return out;
    },

    // Starts a command check. `wait` (ms) is how long to wait for the result; a
    // result nobody waited for is messaged to the assigned conductor.
    async runCheck(runId, stepId, actor, { wait = checkWaitMs } = {}) {
      requireSession(actor);
      const started = await mutate((tx) => {
        const c = locate(tx, runId, stepId);
        requireNotHuman(c, actor);
        if (c.def.type !== 'command') refuse('WRONG_STEP_TYPE', `step '${stepId}' is a ${c.def.type} step, not a command check`);
        if (c.st.status === 'done') refuse('INVALID_TRANSITION', `step '${stepId}' is already done`, { status: 'done' });
        if (c.st.check?.status === 'running') refuse('CHECK_RUNNING', `a check of step '${stepId}' is already running (started ${c.st.check.startedAt})`);
        gateBegin(c);
        gateComplete(c);
        const target = resolveCommandTarget(c.def.command, c.run);
        markStarted(c.st, actor);
        const startedAt = iso();
        c.st.check = {
          status: 'running', command: c.def.command.shell, target, startedAt, startedBy: actorRecord(actor),
          finishedAt: null, exitCode: null, code: null, error: null, durationMs: null,
          stdoutTail: '', stderrTail: '', stdoutBytes: 0, stderrBytes: 0, truncated: { stdout: false, stderr: false },
        };
        trail(c.st, actor, 'check-started', { command: c.def.command.shell, target });
        return { runId: c.run.id, stepId, target, shell: c.def.command.shell, timeoutMs: commandTimeout(c.def.command), env: paramEnv(c.run.params), startedAt };
      });

      const ctx = { awaiting: wait > 0 };
      const finished = (async () => {
        const result = await executeCheck(cc, started);
        return mutate((tx) => recordCheck(tx, started, result, ctx));
      })().catch((e) => { console.error('code-protocol: recording a command check failed', e); });
      inflight.add(finished);
      finished.finally(() => { inflight.delete(finished); notifier.kick(); });

      if (wait > 0) {
        let timer;
        const timeout = new Promise((resolve) => { timer = setTimeout(() => { ctx.awaiting = false; resolve(); }, wait); });
        await Promise.race([finished, timeout]);
        clearTimeout(timer);
      }
      return { runId: started.runId, stepId };
    },

    // Resolves when every running command check has been recorded (tests, shutdown).
    idle: () => Promise.all([...inflight]),
  };

  // Inside the lock: store a finished check. A pass completes the step when the
  // gate allows; otherwise the pass is recorded and the step stays in progress.
  function recordCheck(tx, started, result, ctx) {
    const run = tx.run(started.runId);
    const st = run?.steps[started.stepId];
    if (!st?.check || st.check.status !== 'running' || st.check.startedAt !== started.startedAt) return null;
    const idx = G.stepIndex(run).get(started.stepId);
    dropOutputTails(st);
    st.check = { ...st.check, ...result, finishedAt: iso() };
    trail(st, PLUGIN, 'check-finished', { check: st.check });
    if (result.status === 'passed' && canComplete(run, idx.phase, idx.def)) {
      complete(st, { ...makeSubmission(`command exited 0 in ${result.durationMs ?? '?'} ms`, [], PLUGIN), check: st.check }, PLUGIN, 'done');
    }
    settle(tx, run);
    if (!ctx.awaiting) {
      const outcome = `${result.status} (${Number.isInteger(result.exitCode) ? `exit ${result.exitCode}` : result.code ?? 'no exit code'})`;
      notifier.enqueue(run.id, started.stepId, `[code-protocol] Command check "${messageTitle(substitute(idx.def.title, run.params))}" in run "${messageTitle(run.title)}" (${run.id}) ${outcome}. Read it with code-protocol__get_run.`);
    }
    return { runId: run.id, stepId: started.stepId };
  }

  return engine;
}
