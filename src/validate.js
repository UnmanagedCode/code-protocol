import { CodedError } from './errors.js';
import { SLUG_RE } from './ids.js';
import * as L from './limits.js';
import { compilePattern, envName, mapPhaseTemplates, mapStepTemplates, placeholdersIn } from './params.js';

export const STEP_TYPES = Object.freeze(['freeform', 'checklist', 'human', 'command', 'quorum', 'subprotocol', 'decision']);
// Who records a decision step's choice: a human in the page, or a worker over MCP.
export const DECIDERS = Object.freeze(['human', 'worker']);
// The field each type requires; refused on every other type.
const TYPE_FIELD = Object.freeze({ checklist: 'items', command: 'command', quorum: 'quorum', subprotocol: 'protocolId', decision: 'decision' });
const ARTIFACT_TYPES = new Set(['freeform', 'checklist', 'quorum', 'human', 'decision']);
const STEP_KEYS = new Set(['id', 'title', 'dod', 'type', 'dependsOn', 'artifactsRequired', 'when', 'params', ...Object.values(TYPE_FIELD)]);
const PHASE_KEYS = new Set(['id', 'title', 'description', 'when', 'steps']);
const DECISION_KEYS = new Set(['question', 'decider', 'options']);
const OPTION_KEYS = new Set(['id', 'label']);
const WHEN_KEYS = new Set(['step', 'options']);
const COMMAND_KEYS = new Set(['shell', 'project', 'worktree', 'timeoutMs']);
const QUORUM_KEYS = new Set(['required', 'of']);
const ITEM_KEYS = new Set(['id', 'text']);
const PARAM_KEYS = new Set(['id', 'label', 'pattern']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v);

// The protocol ids `def` names in subprotocol steps.
export function subprotocolRefs(phases) {
  const refs = new Set();
  for (const ph of phases) for (const s of ph.steps) if (s.type === 'subprotocol') refs.add(s.protocolId);
  return refs;
}

// Validates a protocol body {name, description?, params?, phases} and returns its
// normalized form. `protocols` is the store's id → protocol map; `selfId` the id
// being updated (null on create), whose stored phases the candidate replaces when
// looking for sub-protocol cycles. Throws DEFINITION_INVALID with every error.
export function validateProtocol(body, { protocols, selfId = null }) {
  const errors = [];
  const err = (path, code, message) => errors.push({ path, code, message });
  const text = (v, path, { max, required }) => {
    if (v === undefined || v === null) {
      if (required) err(path, 'FIELD_INVALID', 'is required');
      return '';
    }
    if (typeof v !== 'string') { err(path, 'FIELD_INVALID', 'must be a string'); return ''; }
    if (required && v.trim() === '') err(path, 'FIELD_INVALID', 'must not be empty');
    if (v.length > max) err(path, 'FIELD_INVALID', `must be at most ${max} characters`);
    return v;
  };
  const unknownKeys = (obj, allowed, path) => {
    for (const k of Object.keys(obj)) if (!allowed.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  };
  const slug = (v, path) => {
    if (typeof v !== 'string' || !SLUG_RE.test(v)) { err(path, 'FIELD_INVALID', `must match ${SLUG_RE}`); return null; }
    return v;
  };

  if (!isObj(body)) throw new CodedError('DEFINITION_INVALID', 'a protocol definition must be an object', { errors: [{ path: '', code: 'FIELD_INVALID', message: 'must be an object' }] });
  const name = text(body.name, 'name', { max: L.TITLE_MAX_CHARS, required: true });
  const description = text(body.description, 'description', { max: L.TEXT_MAX_CHARS, required: false });

  const params = validateParams(body.params, { text, slug, err });
  const declared = new Set(params.map((p) => p.id).filter((id) => id !== null));

  const phases = [];
  if (!Array.isArray(body.phases) || body.phases.length === 0) {
    err('phases', 'FIELD_INVALID', 'must be a non-empty array');
  } else if (body.phases.length > L.PHASES_MAX) {
    err('phases', 'FIELD_INVALID', `must have at most ${L.PHASES_MAX} phases`);
  } else {
    const phaseIds = new Set();
    // Positions index the normalized `phases` (non-object phases and steps are left out of it); `paths` maps
    // them back to the body paths errors name.
    const stepPhase = new Map(); // stepId → phase index
    const stepPos = new Map(); // stepId → {pi, si}
    const paths = []; // [phase index] → {phase: body path, steps: [body path]}
    body.phases.forEach((ph, pi) => {
      const pp = `phases[${pi}]`;
      if (!isObj(ph)) { err(pp, 'FIELD_INVALID', 'must be an object'); return; }
      unknownKeys(ph, PHASE_KEYS, pp);
      const id = slug(ph.id, `${pp}.id`);
      if (id !== null) {
        if (phaseIds.has(id)) err(`${pp}.id`, 'DUPLICATE_ID', `phase id '${id}' is used twice`);
        phaseIds.add(id);
      }
      const phase = {
        id,
        title: text(ph.title, `${pp}.title`, { max: L.TITLE_MAX_CHARS, required: true }),
        description: text(ph.description, `${pp}.description`, { max: L.TEXT_MAX_CHARS, required: false }),
        ...(ph.when !== undefined ? { when: validateWhen(ph.when, `${pp}.when`, err) } : {}),
        steps: [],
      };
      const cpi = phases.length;
      phases.push(phase);
      paths.push({ phase: pp, steps: [] });
      if (!Array.isArray(ph.steps) || ph.steps.length === 0) { err(`${pp}.steps`, 'FIELD_INVALID', 'must be a non-empty array'); return; }
      if (ph.steps.length > L.STEPS_PER_PHASE_MAX) { err(`${pp}.steps`, 'FIELD_INVALID', `must have at most ${L.STEPS_PER_PHASE_MAX} steps`); return; }
      ph.steps.forEach((s, si) => {
        const sp = `${pp}.steps[${si}]`;
        if (!isObj(s)) { err(sp, 'FIELD_INVALID', 'must be an object'); return; }
        unknownKeys(s, STEP_KEYS, sp);
        const step = validateStep(s, sp, { text, slug, err, protocols, selfId });
        if (step.id !== null) {
          if (stepPhase.has(step.id)) err(`${sp}.id`, 'DUPLICATE_ID', `step id '${step.id}' is used twice in this protocol`);
          else { stepPhase.set(step.id, cpi); stepPos.set(step.id, { pi: cpi, si: phase.steps.length }); }
        }
        phase.steps.push(step);
        paths[cpi].steps.push(sp);
      });
    });
    checkDependencies(phases, stepPhase, paths, err);
    checkConditions(phases, stepPos, paths, err);
    checkTemplates(phases, paths, declared, err);
    checkSubprotocolParams(phases, paths, { protocols, selfId, err });
  }
  if (errors.length === 0) checkSubprotocolCycles(phases, { protocols, selfId, err });
  if (errors.length > 0) {
    throw new CodedError('DEFINITION_INVALID', `the protocol definition is invalid: ${errors[0].path} ${errors[0].message}${errors.length > 1 ? ` (+${errors.length - 1} more)` : ''}`, { errors });
  }
  return { name, description, params, phases };
}

function validateStep(s, sp, { text, slug, err, protocols, selfId }) {
  const type = STEP_TYPES.includes(s.type) ? s.type : null;
  if (type === null) err(`${sp}.type`, 'FIELD_INVALID', `must be one of ${STEP_TYPES.join(', ')}`);
  const step = {
    id: slug(s.id, `${sp}.id`),
    title: text(s.title, `${sp}.title`, { max: L.TITLE_MAX_CHARS, required: true }),
    dod: text(s.dod, `${sp}.dod`, { max: L.TEXT_MAX_CHARS, required: false }),
    type,
    dependsOn: [],
    artifactsRequired: false,
  };
  if (s.when !== undefined) step.when = validateWhen(s.when, `${sp}.when`, err);
  if (s.dependsOn !== undefined) {
    if (!Array.isArray(s.dependsOn) || s.dependsOn.some((d) => typeof d !== 'string')) err(`${sp}.dependsOn`, 'FIELD_INVALID', 'must be an array of step ids');
    else step.dependsOn = [...new Set(s.dependsOn)];
  }
  if (s.artifactsRequired !== undefined) {
    if (typeof s.artifactsRequired !== 'boolean') err(`${sp}.artifactsRequired`, 'FIELD_INVALID', 'must be a boolean');
    else if (s.artifactsRequired && type !== null && !ARTIFACT_TYPES.has(type)) {
      err(`${sp}.artifactsRequired`, 'TYPE_FIELD_MISMATCH', `a ${type} step takes no artifacts`);
    } else step.artifactsRequired = s.artifactsRequired;
  }
  for (const [t, field] of Object.entries(TYPE_FIELD)) {
    const present = s[field] !== undefined;
    if (type === t && !present) err(`${sp}.${field}`, 'FIELD_INVALID', `is required for a ${t} step`);
    if (type !== null && type !== t && present) err(`${sp}.${field}`, 'TYPE_FIELD_MISMATCH', `belongs to ${t} steps, not ${type}`);
  }
  if (type === 'checklist' && s.items !== undefined) step.items = validateItems(s.items, `${sp}.items`, { text, slug, err });
  if (type === 'command' && s.command !== undefined) step.command = validateCommand(s.command, `${sp}.command`, { text, err });
  if (type === 'quorum' && s.quorum !== undefined) step.quorum = validateQuorum(s.quorum, `${sp}.quorum`, err);
  if (type === 'decision' && s.decision !== undefined) step.decision = validateDecision(s.decision, `${sp}.decision`, { text, slug, err });
  if (type === 'subprotocol' && s.protocolId !== undefined) {
    if (typeof s.protocolId !== 'string') err(`${sp}.protocolId`, 'FIELD_INVALID', 'must be a protocol id');
    else {
      if (s.protocolId !== selfId && !protocols.has(s.protocolId)) err(`${sp}.protocolId`, 'SUBPROTOCOL_UNKNOWN', `no protocol '${s.protocolId}'`);
      step.protocolId = s.protocolId;
    }
  }
  if (type === 'subprotocol') step.params = s.params === undefined ? {} : validateStepParams(s.params, `${sp}.params`, err);
  else if (s.params !== undefined && type !== null) err(`${sp}.params`, 'TYPE_FIELD_MISMATCH', `belongs to subprotocol steps, not ${type}`);
  return step;
}

// The protocol's parameter declarations [{id, label, pattern}].
function validateParams(raw, { text, slug, err }) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) { err('params', 'FIELD_INVALID', 'must be an array'); return []; }
  if (raw.length > L.PARAMS_MAX) { err('params', 'FIELD_INVALID', `must have at most ${L.PARAMS_MAX} params`); return []; }
  const ids = new Set();
  return raw.map((p, i) => {
    const pp = `params[${i}]`;
    if (!isObj(p)) { err(pp, 'FIELD_INVALID', 'must be an object'); return { id: null, label: '', pattern: '' }; }
    for (const k of Object.keys(p)) if (!PARAM_KEYS.has(k)) err(`${pp}.${k}`, 'FIELD_INVALID', 'is not a known field');
    const id = slug(p.id, `${pp}.id`);
    if (id !== null) {
      if (ids.has(id)) err(`${pp}.id`, 'DUPLICATE_ID', `param id '${id}' is used twice`);
      ids.add(id);
    }
    const label = text(p.label, `${pp}.label`, { max: L.TITLE_MAX_CHARS, required: true });
    let pattern = '';
    if (typeof p.pattern !== 'string' || p.pattern === '') err(`${pp}.pattern`, 'FIELD_INVALID', 'is required (non-empty string)');
    else if (p.pattern.length > L.PARAM_PATTERN_MAX_CHARS) err(`${pp}.pattern`, 'FIELD_INVALID', `must be at most ${L.PARAM_PATTERN_MAX_CHARS} characters`);
    else {
      pattern = p.pattern;
      try { compilePattern(pattern); } catch (e) { err(`${pp}.pattern`, 'FIELD_INVALID', `is not a valid regular expression: ${e.message}`); }
    }
    return { id, label, pattern };
  });
}

// A sub-protocol step's mapping {childParamId: literal or template}.
function validateStepParams(raw, path, err) {
  if (!isObj(raw)) { err(path, 'FIELD_INVALID', 'must be an object {paramId: value}'); return {}; }
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!SLUG_RE.test(k)) { err(`${path}.${k}`, 'FIELD_INVALID', `the key must match ${SLUG_RE}`); continue; }
    if (typeof v !== 'string' || v.includes('\0') || v.length > L.PARAM_VALUE_MAX_CHARS) {
      err(`${path}.${k}`, 'FIELD_INVALID', `must be a string of at most ${L.PARAM_VALUE_MAX_CHARS} characters without NUL`);
      continue;
    }
    out[k] = v;
  }
  return out;
}

function validateItems(items, path, { text, slug, err }) {
  if (!Array.isArray(items) || items.length === 0 || items.length > L.ITEMS_MAX) {
    err(path, 'FIELD_INVALID', `must be an array of 1..${L.ITEMS_MAX} items`);
    return [];
  }
  const ids = new Set();
  return items.map((it, i) => {
    const ip = `${path}[${i}]`;
    if (!isObj(it)) { err(ip, 'FIELD_INVALID', 'must be an object'); return { id: null, text: '' }; }
    for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) err(`${ip}.${k}`, 'FIELD_INVALID', 'is not a known field');
    const id = slug(it.id, `${ip}.id`);
    if (id !== null) {
      if (ids.has(id)) err(`${ip}.id`, 'DUPLICATE_ID', `item id '${id}' is used twice in this step`);
      ids.add(id);
    }
    return { id, text: text(it.text, `${ip}.text`, { max: L.TEXT_MAX_CHARS, required: true }) };
  });
}

function validateCommand(c, path, { text, err }) {
  const out = { shell: '', project: null, worktree: null, timeoutMs: null };
  if (!isObj(c)) { err(path, 'FIELD_INVALID', 'must be an object'); return out; }
  for (const k of Object.keys(c)) if (!COMMAND_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  out.shell = text(c.shell, `${path}.shell`, { max: L.COMMAND_SHELL_MAX_CHARS, required: true });
  if (out.shell.includes('\0')) err(`${path}.shell`, 'FIELD_INVALID', 'must not contain NUL');
  for (const k of ['project', 'worktree']) {
    if (c[k] === undefined || c[k] === null) continue;
    if (typeof c[k] !== 'string' || c[k].trim() === '' || c[k].length > L.TITLE_MAX_CHARS) err(`${path}.${k}`, 'FIELD_INVALID', 'must be a non-empty name');
    else out[k] = c[k];
  }
  if (c.timeoutMs !== undefined && c.timeoutMs !== null) {
    if (!isInt(c.timeoutMs) || c.timeoutMs < L.COMMAND_MIN_TIMEOUT_MS || c.timeoutMs > L.COMMAND_MAX_TIMEOUT_MS) {
      err(`${path}.timeoutMs`, 'FIELD_INVALID', `must be an integer from ${L.COMMAND_MIN_TIMEOUT_MS} to ${L.COMMAND_MAX_TIMEOUT_MS}`);
    } else out.timeoutMs = c.timeoutMs;
  }
  return out;
}

function validateQuorum(q, path, err) {
  if (!isObj(q)) { err(path, 'FIELD_INVALID', 'must be an object'); return { required: 1, of: 1 }; }
  for (const k of Object.keys(q)) if (!QUORUM_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  const { required, of } = q;
  if (!isInt(required) || !isInt(of) || required < 1 || required > of || of > L.QUORUM_MAX) {
    err(path, 'FIELD_INVALID', `needs integers 1 <= required <= of <= ${L.QUORUM_MAX}`);
  }
  return { required, of };
}

function validateDecision(dec, path, { text, slug, err }) {
  const out = { question: '', decider: null, options: [] };
  if (!isObj(dec)) { err(path, 'FIELD_INVALID', 'must be an object'); return out; }
  for (const k of Object.keys(dec)) if (!DECISION_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  out.question = text(dec.question, `${path}.question`, { max: L.TEXT_MAX_CHARS, required: true });
  if (DECIDERS.includes(dec.decider)) out.decider = dec.decider;
  else err(`${path}.decider`, 'FIELD_INVALID', `must be one of ${DECIDERS.join(', ')}`);
  const opts = dec.options;
  if (!Array.isArray(opts) || opts.length < 2 || opts.length > L.DECISION_OPTIONS_MAX) {
    err(`${path}.options`, 'FIELD_INVALID', `must be an array of 2..${L.DECISION_OPTIONS_MAX} options`);
    return out;
  }
  const ids = new Set();
  out.options = opts.map((o, i) => {
    const op = `${path}.options[${i}]`;
    if (!isObj(o)) { err(op, 'FIELD_INVALID', 'must be an object'); return { id: null, label: '' }; }
    for (const k of Object.keys(o)) if (!OPTION_KEYS.has(k)) err(`${op}.${k}`, 'FIELD_INVALID', 'is not a known field');
    const id = slug(o.id, `${op}.id`);
    if (id !== null) {
      if (ids.has(id)) err(`${op}.id`, 'DUPLICATE_ID', `option id '${id}' is used twice in this step`);
      ids.add(id);
    }
    return { id, label: text(o.label, `${op}.label`, { max: L.TITLE_MAX_CHARS, required: true }) };
  });
  return out;
}

// A condition {step, options}: the step or phase applies only when decision
// `step` picked one of `options`. Stored with options deduplicated, author order kept.
function validateWhen(w, path, err) {
  if (!isObj(w)) { err(path, 'FIELD_INVALID', 'must be an object {step, options}'); return null; }
  for (const k of Object.keys(w)) if (!WHEN_KEYS.has(k)) err(`${path}.${k}`, 'FIELD_INVALID', 'is not a known field');
  let ok = true;
  if (typeof w.step !== 'string' || w.step === '') { err(`${path}.step`, 'FIELD_INVALID', 'must be a decision step id'); ok = false; }
  if (!Array.isArray(w.options) || w.options.length === 0 || w.options.some((o) => typeof o !== 'string')) {
    err(`${path}.options`, 'FIELD_INVALID', 'must be a non-empty array of option ids');
    ok = false;
  }
  return ok ? { step: w.step, options: [...new Set(w.options)] } : null;
}

// Every condition names an earlier decision step and options it has. A step's
// decision sits in an earlier phase or earlier in its own phase; a phase's
// decision sits in an earlier phase.
function checkConditions(phases, stepPos, paths, err) {
  const check = (when, path, ok, what) => {
    if (!when) return;
    const pos = stepPos.get(when.step);
    if (!pos) { err(path, 'CONDITION_UNKNOWN', `${what} is conditioned on unknown step '${when.step}'`); return; }
    const target = phases[pos.pi].steps[pos.si];
    if (target.type !== 'decision') { err(path, 'CONDITION_NOT_DECISION', `${what} is conditioned on '${when.step}', a ${target.type} step, not a decision`); return; }
    if (!ok(pos)) { err(path, 'CONDITION_FORWARD', `${what} is conditioned on decision '${when.step}', which does not come before it`); return; }
    const known = (target.decision?.options ?? []).map((o) => o.id);
    const unknown = when.options.filter((o) => !known.includes(o));
    if (unknown.length > 0) err(path, 'CONDITION_OPTION_UNKNOWN', `decision '${when.step}' has no option ${unknown.map((o) => `'${o}'`).join(', ')}; its options are ${known.join(', ')}`);
  };
  phases.forEach((ph, pi) => {
    check(ph.when, `${paths[pi].phase}.when`, (pos) => pos.pi < pi, `phase '${ph.id}'`);
    ph.steps.forEach((s, si) => {
      check(s.when, `${paths[pi].steps[si]}.when`, (pos) => pos.pi < pi || (pos.pi === pi && pos.si < si), `step '${s.id}'`);
    });
  });
}

// Placeholders in the template fields (src/params.js) and in sub-protocol
// mappings must name a declared param; none may appear in a command's shell.
function checkTemplates(phases, paths, declared, err) {
  const checker = (base) => (t, rel) => {
    for (const id of placeholdersIn(t)) {
      if (!declared.has(id)) err(`${base}.${rel}`, 'PARAM_UNDECLARED', `placeholder {{${id}}} names no declared param`);
    }
    return t;
  };
  phases.forEach((ph, pi) => {
    mapPhaseTemplates(ph, checker(paths[pi].phase));
    ph.steps.forEach((s, si) => {
      const sp = paths[pi].steps[si];
      mapStepTemplates(s, checker(sp));
      if (s.type === 'command') {
        for (const id of placeholdersIn(s.command?.shell ?? '')) {
          err(`${sp}.command.shell`, 'PARAM_IN_SHELL', `a command's shell takes no placeholders: use "$${envName(id)}" instead of {{${id}}}`);
        }
      }
      for (const [k, v] of Object.entries(s.params ?? {})) checker(`${sp}.params`)(v, k);
    });
  });
}

// A sub-protocol step's mapping fits the child's declaration where that can be
// known now: keys, completeness, and literal values. Templated values are
// checked when a run starts (checkParamTree).
function checkSubprotocolParams(phases, paths, { protocols, selfId, err }) {
  phases.forEach((ph, pi) => ph.steps.forEach((s, si) => {
    if (s.type !== 'subprotocol' || s.protocolId === selfId || !protocols.has(s.protocolId)) return;
    const sp = `${paths[pi].steps[si]}.params`;
    const decls = protocols.get(s.protocolId).params;
    const byId = new Map(decls.map((d) => [d.id, d]));
    for (const [k, v] of Object.entries(s.params)) {
      const d = byId.get(k);
      if (!d) err(`${sp}.${k}`, 'SUBPROTOCOL_PARAM_INVALID', `protocol '${s.protocolId}' declares no param '${k}'`);
      else if (placeholdersIn(v).length === 0 && !compilePattern(d.pattern).test(v)) err(`${sp}.${k}`, 'SUBPROTOCOL_PARAM_INVALID', `does not match the pattern ${d.pattern} of param '${k}'`);
    }
    const missing = decls.filter((d) => !Object.hasOwn(s.params, d.id)).map((d) => d.id);
    if (missing.length > 0) err(sp, 'SUBPROTOCOL_PARAM_INVALID', `protocol '${s.protocolId}' needs ${missing.map((m) => `'${m}'`).join(', ')} mapped`);
  }));
}

function checkDependencies(phases, stepPhase, paths, err) {
  phases.forEach((ph, pi) => ph.steps.forEach((s, si) => {
    for (const d of s.dependsOn) {
      const path = `${paths[pi].steps[si]}.dependsOn`;
      if (d === s.id) err(path, 'DEPENDENCY_SELF', `step '${s.id}' depends on itself`);
      else if (!stepPhase.has(d)) err(path, 'DEPENDENCY_UNKNOWN', `step '${s.id}' depends on unknown step '${d}'`);
      else if (stepPhase.get(d) !== pi) err(path, 'DEPENDENCY_CROSS_PHASE', `step '${s.id}' depends on '${d}' in another phase; dependencies stay inside one phase`);
    }
  }));
  // Cycle search per phase (depth-first, white/grey/black). A condition on a
  // decision in the same phase is an implicit dependency on that decision.
  phases.forEach((ph, pi) => {
    const edges = (s) => {
      const out = s.dependsOn.filter((d) => d !== s.id && stepPhase.get(d) === pi);
      const w = s.when?.step;
      if (w !== undefined && w !== s.id && stepPhase.get(w) === pi && !out.includes(w)) out.push(w);
      return out;
    };
    const deps = new Map(ph.steps.filter((s) => s.id !== null).map((s) => [s.id, edges(s)]));
    const state = new Map();
    const stack = [];
    const reported = new Set();
    const visit = (id) => {
      state.set(id, 'grey');
      stack.push(id);
      for (const d of deps.get(id) ?? []) {
        if (state.get(d) === 'grey') {
          const cycle = [...stack.slice(stack.indexOf(d)), d];
          const key = [...cycle].slice(0, -1).sort().join(',');
          if (!reported.has(key)) {
            reported.add(key);
            err(`${paths[pi].phase}.steps`, 'DEPENDENCY_CYCLE', `dependency cycle: ${cycle.join(' -> ')}`);
          }
        } else if (!state.has(d)) visit(d);
      }
      stack.pop();
      state.set(id, 'black');
    };
    for (const id of deps.keys()) if (!state.has(id)) visit(id);
  });
}

// A protocol must never reach itself through sub-protocol steps.
function checkSubprotocolCycles(phases, { protocols, selfId, err }) {
  const SELF = selfId ?? '(this protocol)';
  const refsOf = (id) => (id === SELF ? subprotocolRefs(phases) : protocols.has(id) ? subprotocolRefs(protocols.get(id).phases) : new Set());
  const path = [SELF];
  const seen = new Set();
  const walk = (id) => {
    for (const r of refsOf(id)) {
      if (r === SELF) {
        err('phases', 'SUBPROTOCOL_CYCLE', `sub-protocol cycle: ${[...path, r].join(' -> ')}`);
        return true;
      }
      if (seen.has(r)) continue;
      seen.add(r);
      path.push(r);
      if (walk(r)) return true;
      path.pop();
    }
    return false;
  };
  walk(SELF);
}
