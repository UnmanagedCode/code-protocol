import { TRAIL_MAX_ENTRIES, TRAIL_PREVIEW_CHARS, TRAIL_SUMMARY_ARTIFACTS } from './limits.js';

// A step's trail is its bounded history. A submission's proof and artifacts are
// stored in full only once, on the step's current `submission` / `signoff` (or a
// checklist item's); every trail entry carries a summary of them. The trail keeps
// the latest TRAIL_MAX_ENTRIES entries and counts the dropped ones in
// `st.trailDropped`.

const clip = (s, n) => {
  if (typeof s !== 'string') return s ?? null;
  const points = [...s];
  return points.length > n ? `${points.slice(0, n - 1).join('')}…` : s;
};

export const stripTails = (c) => (c && (c.stdoutTail !== null || c.stderrTail !== null) ? { ...c, stdoutTail: null, stderrTail: null } : c);

export function submissionSummary(sub) {
  if (!sub) return null;
  return {
    proofPreview: clip(sub.proof, TRAIL_PREVIEW_CHARS),
    proofChars: sub.proof.length,
    ...(sub.option !== undefined ? { option: sub.option } : {}),
    artifactCount: sub.artifacts.length,
    artifacts: sub.artifacts.slice(0, TRAIL_SUMMARY_ARTIFACTS).map((a) => (a.kind === 'file'
      ? { kind: 'file', project: a.project, worktree: a.worktree, path: clip(a.path, TRAIL_PREVIEW_CHARS), lines: a.lines, snapshotChars: a.snapshot?.text.length ?? 0 }
      : { kind: 'content', label: clip(a.label, TRAIL_PREVIEW_CHARS), chars: a.text.length })),
    submittedBy: sub.submittedBy,
    submittedAt: sub.submittedAt,
    ...(sub.acceptedBy ? { acceptedBy: sub.acceptedBy, acceptedAt: sub.acceptedAt } : {}),
    ...(sub.check ? { check: stripTails(sub.check) } : {}),
  };
}

// Appends `entry`, summarizing any submission/signoff/attestations it carries,
// then trims the oldest entries past TRAIL_MAX_ENTRIES.
export function appendTrail(st, entry) {
  const e = { ...entry };
  for (const k of ['submission', 'signoff']) if (k in e) e[k] = submissionSummary(e[k]);
  if (e.attestations) e.attestations = e.attestations.map((a) => ({ actor: a.actor, verdict: a.verdict, at: a.at }));
  st.trail.push(e);
  const excess = st.trail.length - TRAIL_MAX_ENTRIES;
  if (excess > 0) {
    st.trail.splice(0, excess);
    st.trailDropped = (st.trailDropped ?? 0) + excess;
  }
}

// Only a step's latest CheckResult keeps output tails: called before a new
// check-finished entry (and on recovery), it nulls the tails of every check
// already on the step — in the trail and in the last cleared sign-off. Summaries
// never carry tails.
export function dropOutputTails(st) {
  for (const e of st.trail) if (e.check) e.check = stripTails(e.check);
  const cleared = st.lastCleared?.submission;
  if (cleared?.check) st.lastCleared = { ...st.lastCleared, submission: { ...cleared, check: stripTails(cleared.check) } };
}
