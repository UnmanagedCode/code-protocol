import * as G from './gating.js';
import { TEXT_PROOF_PREVIEW_CHARS } from './limits.js';

// JSON views of protocols and runs, and their text renderings, shared by the MCP
// tools and the HTTP API. `engine` supplies the reads (peekRun, rootOf).

export function protocolSummary(p) {
  return {
    id: p.id, name: p.name, description: p.description,
    phases: p.phases.length, steps: p.phases.reduce((n, ph) => n + ph.steps.length, 0),
    revision: p.revision, updatedAt: p.updatedAt,
  };
}

export function runBrief(engine, run) {
  const root = engine.rootOf(run);
  return {
    id: run.id, title: run.title, protocolId: run.protocolId, protocolName: run.protocolName, status: run.status,
    conductorSessionId: root?.conductorSessionId ?? null,
    project: run.project, worktree: run.worktree, parent: run.parent, progress: G.progress(run),
    createdAt: run.createdAt, completedAt: run.completedAt,
  };
}

export function stepView(run, stepId, { trail = false } = {}) {
  const { phase, def } = G.stepIndex(run).get(stepId);
  const st = run.steps[stepId];
  const v = {
    id: def.id, title: def.title, type: def.type, dod: def.dod,
    status: G.viewStatus(run, stepId, phase), locked: G.phaseLocked(run, phase),
    dependsOn: def.dependsOn, depsDone: G.depsDone(run, def), artifactsRequired: def.artifactsRequired,
    submission: st.submission, signoff: st.signoff, lastCleared: st.lastCleared ?? null,
  };
  if (def.type === 'checklist') v.items = def.items.map((i) => ({ id: i.id, text: i.text, lastCleared: null, ...st.items[i.id] }));
  if (def.type === 'quorum') {
    const t = G.quorumTally(st.attestations, def.quorum);
    v.quorum = { required: def.quorum.required, of: def.quorum.of, approvals: t.approvals, objections: t.objections };
    v.attestations = st.attestations;
  }
  if (def.type === 'command') v.check = st.check;
  if (def.type === 'subprotocol') v.childRunId = st.childRunId;
  if (trail) {
    v.trail = st.trail;
    v.trailDropped = st.trailDropped ?? 0;
  }
  return v;
}

export function runView(engine, run, { trail = false } = {}) {
  return {
    ...runBrief(engine, run),
    phases: run.definition.phases.map((ph, k) => ({
      id: ph.id, title: ph.title, status: G.phaseStatus(run, k),
      steps: ph.steps.map((s) => stepView(run, s.id, { trail })),
    })),
  };
}

// The result of a step mutation: {run: RunBrief, step: StepView}.
export function stepResult(engine, { runId, stepId }) {
  const run = engine.peekRun(runId);
  return { run: runBrief(engine, run), step: stepView(run, stepId) };
}

// ---------------------------------------------------------------- text ----

// Full proof and artifacts of the step's current submission or sign-off (the
// trail holds summaries only).
const clearedLines = (label, c) => [`${label} (${c.event} ${c.at} by ${who(c.by)}):`, ...submissionLines(c.submission)];

function submissionLines(sub) {
  return [`  by ${who(sub.submittedBy)}${sub.acceptedBy ? `, accepted by ${who(sub.acceptedBy)}` : ''}:`, indent(sub.proof, 4), ...artifactLines(sub.artifacts)];
}

const who = (a) => (a ? (a.sessionId ? `${a.kind} ${a.sessionId}` : a.kind) : 'unknown');
const preview = (s) => {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > TEXT_PROOF_PREVIEW_CHARS ? `${one.slice(0, TEXT_PROOF_PREVIEW_CHARS)}…` : one;
};
const target = (r) => (r.project ? (r.worktree ? `${r.project}/${r.worktree}` : r.project) : 'none');

export function textProtocols({ protocols }) {
  if (protocols.length === 0) return 'No protocols yet. Humans create them in the Code Protocol page.';
  return protocols.map((p) => `${p.id}  ${p.name} — ${p.phases} phases, ${p.steps} steps (rev ${p.revision})`).join('\n');
}

function stepDefDetail(s) {
  const bits = [];
  if (s.dependsOn.length) bits.push(`depends on ${s.dependsOn.join(', ')}`);
  if (s.artifactsRequired) bits.push('artifacts required');
  if (s.type === 'checklist') bits.push(`items: ${s.items.map((i) => i.id).join(', ')}`);
  if (s.type === 'command') bits.push(`command: ${s.command.shell}${s.command.project ? ` in ${s.command.project}${s.command.worktree ? `/${s.command.worktree}` : ''}` : ''}`);
  if (s.type === 'quorum') bits.push(`quorum ${s.quorum.required} of ${s.quorum.of}`);
  if (s.type === 'subprotocol') bits.push(`sub-protocol ${s.protocolId}`);
  return bits.length ? ` — ${bits.join('; ')}` : '';
}

export function textProtocol({ protocol: p }) {
  const lines = [`${p.id}  ${p.name} (rev ${p.revision})`];
  if (p.description) lines.push(p.description);
  p.phases.forEach((ph, k) => {
    lines.push('', `## ${k + 1}. ${ph.title} [${ph.id}]`);
    for (const s of ph.steps) {
      lines.push(`- ${s.id} — ${s.title} (${s.type})${stepDefDetail(s)}`);
      if (s.dod) lines.push(`  done when: ${preview(s.dod)}`);
    }
  });
  return lines.join('\n');
}

const briefLine = (r) => `${r.id} [${r.status}] ${r.title} — ${r.protocolName} · ${r.progress.stepsDone}/${r.progress.steps} steps · conductor ${r.conductorSessionId ?? 'none'}${r.parent ? ` · sub-run of ${r.parent.runId}/${r.parent.stepId}` : ''}`;

export function textRuns({ runs }) {
  return runs.length === 0 ? 'No runs.' : runs.map(briefLine).join('\n');
}

const runHeader = (r) => `run ${r.id} "${r.title}" [${r.status}] · protocol ${r.protocolName} (${r.protocolId}) · conductor ${r.conductorSessionId ?? 'none'} · target ${target(r)} · ${r.progress.stepsDone}/${r.progress.steps} steps${r.parent ? ` · sub-run of ${r.parent.runId}/${r.parent.stepId}` : ''}`;

// `full`: the step detail, which prints the pending proof in full already.
function stepHints(s, { full = false } = {}) {
  const lines = [];
  if (s.dependsOn.length) lines.push(`  deps: ${s.dependsOn.join(', ')}${s.depsDone ? ' (done)' : ' (pending)'}`);
  if (s.submission && !full) lines.push(`  pending proof by ${who(s.submission.submittedBy)}: ${preview(s.submission.proof)}`);
  if (s.items) for (const i of s.items) lines.push(`  [${i.status}] item ${i.id} — ${preview(i.text)}`);
  if (s.quorum) lines.push(`  quorum: ${s.quorum.approvals} approvals, ${s.quorum.objections} objections (needs ${s.quorum.required} of ${s.quorum.of})`);
  if (s.check) lines.push(`  check: ${s.check.status}${s.check.exitCode !== null ? ` (exit ${s.check.exitCode})` : s.check.code ? ` (${s.check.code})` : ''}`);
  if (s.childRunId) lines.push(`  child run: ${s.childRunId}`);
  return lines;
}

export function textRun({ run }) {
  const lines = [runHeader(run)];
  for (const ph of run.phases) {
    lines.push('', `## ${ph.title} [${ph.status}]`);
    for (const s of ph.steps) lines.push(`[${s.status}] ${s.id} — ${s.title} (${s.type})`, ...stepHints(s));
  }
  return lines.join('\n');
}

function artifactLines(artifacts) {
  return artifacts.map((a) => (a.kind === 'content'
    ? `    artifact ${a.label ?? 'content'}:\n${indent(a.text, 6)}`
    : `    artifact ${a.project}${a.worktree ? `/${a.worktree}` : ''}:${a.path}${a.lines ? `:${a.lines.start}-${a.lines.end}` : ''}${a.snapshot ? `\n${indent(a.snapshot.text, 6)}` : ''}`));
}
const indent = (text, n) => text.replace(/\n$/, '').split('\n').map((l) => `${' '.repeat(n)}${l}`).join('\n');

function trailLine(e) {
  const head = `${e.at} ${who(e.actor)} ${e.event}${e.itemId ? ` item ${e.itemId}` : ''}`;
  const lines = [head];
  if (e.reason) lines.push(`    reason: ${e.reason}`);
  if (e.verdict) lines.push(`    verdict: ${e.verdict}${e.note ? ` — ${e.note}` : ''}`);
  if (e.childRunId) lines.push(`    child run: ${e.childRunId}`);
  if (e.event === 'check-started') lines.push(`    $ ${e.command}`);
  if (e.check && e.event === 'check-finished') {
    const c = e.check;
    lines.push(`    ${c.status}${c.exitCode !== null ? ` exit ${c.exitCode}` : ''}${c.code ? ` ${c.code}` : ''}${c.durationMs !== null ? ` in ${c.durationMs} ms` : ''}${c.error ? ` — ${c.error}` : ''}`);
    if (c.stdoutTail) lines.push(`    stdout${c.truncated.stdout ? ' (tail)' : ''}:`, indent(c.stdoutTail, 6));
    if (c.stderrTail) lines.push(`    stderr${c.truncated.stderr ? ' (tail)' : ''}:`, indent(c.stderrTail, 6));
  }
  const sub = e.submission ?? e.signoff;
  if (sub) {
    lines.push(`    proof by ${who(sub.submittedBy)} (${sub.proofChars} chars): ${preview(sub.proofPreview)}`);
    for (const a of sub.artifacts) {
      lines.push(a.kind === 'file'
        ? `    artifact ${a.project}${a.worktree ? `/${a.worktree}` : ''}:${a.path}${a.lines ? `:${a.lines.start}-${a.lines.end}` : ''}${a.snapshotChars ? ` (${a.snapshotChars} chars snapshotted)` : ''}`
        : `    artifact ${a.label ?? 'content'} (${a.chars} chars)`);
    }
    if (sub.artifactCount > sub.artifacts.length) lines.push(`    … ${sub.artifactCount - sub.artifacts.length} more artifacts`);
  }
  if (e.event === 'notify-failed') lines.push(`    after ${e.attempts} attempts: ${e.lastError}`);
  return lines.join('\n');
}

export function textStep({ run, step }) {
  const lines = [runHeader(run), '', `[${step.status}] ${step.id} — ${step.title} (${step.type})`];
  if (step.dod) lines.push(`done when: ${step.dod}`);
  if (step.submission) lines.push('', 'pending proof:', ...submissionLines(step.submission));
  if (step.signoff) lines.push('', 'signed off:', ...submissionLines(step.signoff));
  if (step.lastCleared) lines.push('', ...clearedLines('last cleared', step.lastCleared));
  for (const i of step.items ?? []) {
    if (i.submission) lines.push('', `item ${i.id} (${i.status}):`, ...submissionLines(i.submission));
    if (i.lastCleared) lines.push('', ...clearedLines(`item ${i.id} last cleared`, i.lastCleared));
  }
  lines.push(...stepHints(step, { full: true }), '', `trail${step.trailDropped ? ` (${step.trailDropped} older entries dropped)` : ''}:`);
  lines.push(...(step.trail.length ? step.trail.map(trailLine) : ['  (empty)']));
  return lines.join('\n');
}

export function textStepResult({ run, step }) {
  const check = step.check ? ` · check ${step.check.status}${step.check.exitCode !== null ? ` (exit ${step.check.exitCode})` : step.check.code ? ` (${step.check.code})` : ''}` : '';
  const child = step.childRunId ? ` · child run ${step.childRunId}` : '';
  return `step ${step.id}: ${step.status}${check}${child} · run ${run.status} (${run.progress.stepsDone}/${run.progress.steps} steps)`;
}
