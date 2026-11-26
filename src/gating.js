// Pure gating rules over a run record. Stored step statuses are open |
// in-progress | proof-submitted | done; "locked" is derived here and never stored.

// stepId → {phase (index), def}. Step ids are unique across a protocol.
export function stepIndex(run) {
  const idx = new Map();
  run.definition.phases.forEach((ph, phase) => {
    for (const def of ph.steps) idx.set(def.id, { phase, def });
  });
  return idx;
}

const phaseDone = (run, k) => run.definition.phases[k].steps.every((s) => run.steps[s.id].status === 'done');

// A phase is locked while any step of an earlier phase is not done.
export function phaseLocked(run, k) {
  for (let i = 0; i < k; i++) if (!phaseDone(run, i)) return true;
  return false;
}

export const pendingDeps = (run, def) => def.dependsOn.filter((id) => run.steps[id].status !== 'done');
export const depsDone = (run, def) => pendingDeps(run, def).length === 0;

export function phaseStatus(run, k) {
  if (phaseLocked(run, k)) return 'locked';
  return phaseDone(run, k) ? 'complete' : 'active';
}

export const runDone = (run) => Object.values(run.steps).every((s) => s.status === 'done');

// The status a reader sees: an open step in a locked phase reads "locked".
export function viewStatus(run, stepId, phase) {
  const status = run.steps[stepId].status;
  return status === 'open' && phaseLocked(run, phase) ? 'locked' : status;
}

// Every step of the same phase that transitively depends on `stepId`, in
// definition order.
export function dependentsClosure(run, stepId) {
  const { phase } = stepIndex(run).get(stepId);
  const steps = run.definition.phases[phase].steps;
  const found = new Set();
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of steps) {
      if (found.has(s.id) || s.id === stepId) continue;
      if (s.dependsOn.some((d) => d === stepId || found.has(d))) { found.add(s.id); grew = true; }
    }
  }
  return steps.filter((s) => found.has(s.id)).map((s) => s.id);
}

export function progress(run) {
  const phases = run.definition.phases.length;
  let phasesComplete = 0;
  for (let k = 0; k < phases; k++) if (phaseDone(run, k)) phasesComplete++;
  const all = Object.values(run.steps);
  return { steps: all.length, stepsDone: all.filter((s) => s.status === 'done').length, phases, phasesComplete };
}

// Quorum verdicts: only the first `of` (M) count.
export function quorumTally(attestations, quorum) {
  const counted = attestations.slice(0, quorum.of);
  const approvals = counted.filter((a) => a.verdict === 'approve').length;
  const objections = counted.length - approvals;
  return { approvals, objections, met: approvals >= quorum.required, failed: objections > quorum.of - quorum.required };
}
