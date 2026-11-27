// Pure gating rules over a run record. Stored step statuses are open |
// in-progress | proof-submitted | done; "locked", "pending" and "skipped" are
// derived here and never stored. A step or phase whose condition names a decision
// that picked another option is skipped; decisions are final, so a skip never
// reverts. A skipped step counts as done for phase locks, dependencies and run
// completion.

// stepId → {phase (index), def}. Step ids are unique across a protocol.
export function stepIndex(run) {
  const idx = new Map();
  run.definition.phases.forEach((ph, phase) => {
    for (const def of ph.steps) idx.set(def.id, { phase, def });
  });
  return idx;
}

// One condition {step: D, options} → {state: yes|no|pending, decisionId, option}.
// A skipped D answers "no" with D's own root cause (the decision and option that
// skipped it); a done D answers by its signed-off option.
function resolve(run, cond, idx) {
  const up = conditionOf(run, cond.step, idx);
  if (up?.state === 'skipped') return { state: 'no', decisionId: up.decisionId, option: up.option };
  const st = run.steps[cond.step];
  if (st.status === 'done') {
    const option = st.signoff.option;
    return { state: cond.options.includes(option) ? 'yes' : 'no', decisionId: cond.step, option };
  }
  return { state: 'pending', decisionId: cond.step, option: null };
}

// Folds conditions (evaluated in order) into null | {state: active|pending|skipped,
// decisionId, option}: any "no" skips (the first is the cause); else any pending
// is pending; else active, naming the last condition.
function fold(run, conds, idx) {
  if (conds.length === 0) return null;
  const rs = conds.map((c) => resolve(run, c, idx));
  const no = rs.find((r) => r.state === 'no');
  if (no) return { state: 'skipped', decisionId: no.decisionId, option: no.option };
  const pending = rs.find((r) => r.state === 'pending');
  if (pending) return { state: 'pending', decisionId: pending.decisionId, option: null };
  const last = rs[rs.length - 1];
  return { state: 'active', decisionId: last.decisionId, option: last.option };
}

// A step's condition: its phase's `when`, then its own. Conditions only name
// earlier decisions, so the recursion through `resolve` ends.
export function conditionOf(run, stepId, idx = stepIndex(run)) {
  const { phase, def } = idx.get(stepId);
  const ph = run.definition.phases[phase];
  return fold(run, [ph.when, def.when].filter(Boolean), idx);
}

export function phaseConditionOf(run, k, idx = stepIndex(run)) {
  const w = run.definition.phases[k].when;
  return fold(run, w ? [w] : [], idx);
}

export const isSkipped = (run, id, idx = stepIndex(run)) => conditionOf(run, id, idx)?.state === 'skipped';
// Done, or skipped: nothing left to do.
export const isSettled = (run, id, idx = stepIndex(run)) => run.steps[id].status === 'done' || isSkipped(run, id, idx);

const phaseDone = (run, k, idx) => run.definition.phases[k].steps.every((s) => isSettled(run, s.id, idx));

// A phase is locked while any step of an earlier phase is not settled.
export function phaseLocked(run, k, idx = stepIndex(run)) {
  for (let i = 0; i < k; i++) if (!phaseDone(run, i, idx)) return true;
  return false;
}

export const pendingDeps = (run, def, idx = stepIndex(run)) => def.dependsOn.filter((id) => !isSettled(run, id, idx));
export const depsDone = (run, def, idx = stepIndex(run)) => pendingDeps(run, def, idx).length === 0;

export function phaseStatus(run, k, idx = stepIndex(run)) {
  if (phaseConditionOf(run, k, idx)?.state === 'skipped') return 'skipped';
  if (phaseLocked(run, k, idx)) return 'locked';
  return phaseDone(run, k, idx) ? 'complete' : 'active';
}

export function runDone(run) {
  const idx = stepIndex(run);
  return Object.keys(run.steps).every((id) => isSettled(run, id, idx));
}

// The status a reader sees: "skipped" when the step's decision picked another
// option; "pending" while an open step's decision is not made; "locked" for an
// open step in a locked phase; otherwise the stored status.
export function viewStatus(run, stepId, phase, idx = stepIndex(run)) {
  const status = run.steps[stepId].status;
  const cond = conditionOf(run, stepId, idx);
  if (cond?.state === 'skipped') return 'skipped';
  if (cond?.state === 'pending' && status === 'open') return 'pending';
  return status === 'open' && phaseLocked(run, phase, idx) ? 'locked' : status;
}

// Every step of the same phase that transitively depends on `stepId`, in
// definition order. Decision steps are final: the closure neither includes a
// decision nor passes through one.
export function dependentsClosure(run, stepId) {
  const { phase } = stepIndex(run).get(stepId);
  const steps = run.definition.phases[phase].steps;
  const found = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of steps) {
      if (found.has(s.id) || s.id === stepId || s.type === 'decision') continue;
      if (s.dependsOn.some((d) => d === stepId || found.has(d))) { found.add(s.id); grew = true; }
    }
  }
  return steps.filter((s) => found.has(s.id)).map((s) => s.id);
}

export function progress(run) {
  const idx = stepIndex(run);
  const phases = run.definition.phases.length;
  let phasesComplete = 0;
  let phasesSkipped = 0;
  for (let k = 0; k < phases; k++) {
    if (phaseConditionOf(run, k, idx)?.state === 'skipped') phasesSkipped++;
    else if (phaseDone(run, k, idx)) phasesComplete++;
  }
  const ids = Object.keys(run.steps);
  return {
    steps: ids.length,
    stepsDone: ids.filter((id) => run.steps[id].status === 'done').length,
    stepsSkipped: ids.filter((id) => isSkipped(run, id, idx)).length,
    phases,
    phasesComplete,
    phasesSkipped,
  };
}

// Quorum verdicts: only the first `of` (M) count.
export function quorumTally(attestations, quorum) {
  const counted = attestations.slice(0, quorum.of);
  const approvals = counted.filter((a) => a.verdict === 'approve').length;
  const objections = counted.length - approvals;
  return { approvals, objections, met: approvals >= quorum.required, failed: objections > quorum.of - quorum.required };
}
