import * as G from './gating.js';
import { TEXT_PROOF_PREVIEW_CHARS } from './limits.js';
import { mapPhaseTemplates, mapStepTemplates, substitute } from './params.js';

// JSON views of protocols and runs, and their text renderings, shared by the MCP
// tools and the HTTP API. `engine` supplies the reads (peekRun, rootOf).

export function protocolSummary(p) {
  return {
    id: p.id, name: p.name, description: p.description, params: p.params,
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

// A resolved condition with the decision's title and the chosen option's label
// (both null while the decision is pending).
function conditionView(cond, idx, params) {
  if (!cond) return null;
  const dec = idx.get(cond.decisionId).def;
  const opt = cond.option === null ? null : dec.decision.options.find((o) => o.id === cond.option);
  return { state: cond.state, decisionId: cond.decisionId, decisionTitle: substitute(dec.title, params), option: cond.option, optionLabel: opt ? substitute(opt.label, params) : null };
}

export function stepView(run, stepId, { trail = false } = {}, idx = G.stepIndex(run)) {
  const { phase, def: raw } = idx.get(stepId);
  // Display text carries the run's param values; the stored definition stays raw.
  const def = mapStepTemplates(raw, (t) => substitute(t, run.params));
  const st = run.steps[stepId];
  const v = {
    id: def.id, title: def.title, type: def.type, dod: def.dod,
    status: G.viewStatus(run, stepId, phase, idx), locked: G.phaseLocked(run, phase, idx),
    dependsOn: def.dependsOn, depsDone: G.depsDone(run, def, idx), artifactsRequired: def.artifactsRequired,
    when: def.when ?? null, condition: conditionView(G.conditionOf(run, stepId, idx), idx, run.params),
    submission: st.submission, signoff: st.signoff, lastCleared: st.lastCleared ?? null,
  };
  if (def.type === 'decision') {
    v.decision = {
      question: def.decision.question, decider: def.decision.decider,
      options: def.decision.options.map((o) => ({ id: o.id, label: o.label })),
      chosen: st.status === 'done' ? st.signoff.option : null,
    };
  }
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
  const idx = G.stepIndex(run);
  return {
    ...runBrief(engine, run),
    params: run.definitions[run.protocolId].params.map((d) => ({ id: d.id, label: d.label, value: run.params[d.id] })),
    phases: run.definition.phases.map((raw, k) => {
      const ph = mapPhaseTemplates(raw, (t) => substitute(t, run.params));
      return {
        id: ph.id, title: ph.title, status: G.phaseStatus(run, k, idx),
        when: ph.when ?? null, condition: conditionView(G.phaseConditionOf(run, k, idx), idx, run.params),
        steps: ph.steps.map((s) => stepView(run, s.id, { trail }, idx)),
      };
    }),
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
  return protocols.map((p) => `${p.id}  ${p.name} — ${p.phases} phases, ${p.steps} steps (rev ${p.revision})${p.params.length ? ` · params: ${p.params.map((d) => d.id).join(', ')}` : ''}`).join('\n');
}

const whenText = (w) => `when ${w.step} ∈ {${w.options.join(', ')}}`;

function stepDefDetail(s) {
  const bits = [];
  if (s.when) bits.push(whenText(s.when));
  if (s.dependsOn.length) bits.push(`depends on ${s.dependsOn.join(', ')}`);
  if (s.artifactsRequired) bits.push('artifacts required');
  if (s.type === 'checklist') bits.push(`items: ${s.items.map((i) => i.id).join(', ')}`);
  if (s.type === 'command') bits.push(`command: ${s.command.shell}${s.command.project ? ` in ${s.command.project}${s.command.worktree ? `/${s.command.worktree}` : ''}` : ''}`);
  if (s.type === 'quorum') bits.push(`quorum ${s.quorum.required} of ${s.quorum.of}`);
  if (s.type === 'subprotocol') bits.push(`sub-protocol ${s.protocolId}${Object.keys(s.params).length ? ` with ${Object.entries(s.params).map(([k, v]) => `${k}=${v}`).join(', ')}` : ''}`);
  if (s.type === 'decision') bits.push(`decides (${s.decision.decider}): ${preview(s.decision.question)} — ${optionList(s.decision.options, ': ', ' | ')}`);
  return bits.length ? ` — ${bits.join('; ')}` : '';
}

export function textProtocol({ protocol: p }) {
  const lines = [`${p.id}  ${p.name} (rev ${p.revision})`];
  if (p.description) lines.push(p.description);
  if (p.params.length) lines.push('params:', ...p.params.map((d) => `  ${d.id} — ${d.label} (pattern ${d.pattern})`));
  p.phases.forEach((ph, k) => {
    lines.push('', `## ${k + 1}. ${ph.title} [${ph.id}]${ph.when ? ` ${whenText(ph.when)}` : ''}`);
    for (const s of ph.steps) {
      lines.push(`- ${s.id} — ${s.title} (${s.type})${stepDefDetail(s)}`);
      if (s.dod) lines.push(`  done when: ${preview(s.dod)}`);
    }
  });
  return lines.join('\n');
}

const optionList = (options, sep, join) => options.map((o) => `${o.id}${sep}${o.label}`).join(join);
// `<done>/<steps> steps[ · <n> skipped]`
const stepCount = (p) => `${p.stepsDone}/${p.steps} steps${p.stepsSkipped ? ` · ${p.stepsSkipped} skipped` : ''}`;

const briefLine = (r) => `${r.id} [${r.status}] ${r.title} — ${r.protocolName} · ${stepCount(r.progress)} · conductor ${r.conductorSessionId ?? 'none'}${r.parent ? ` · sub-run of ${r.parent.runId}/${r.parent.stepId}` : ''}`;

export function textRuns({ runs }) {
  return runs.length === 0 ? 'No runs.' : runs.map(briefLine).join('\n');
}

const runHeader = (r) => `run ${r.id} "${r.title}" [${r.status}] · protocol ${r.protocolName} (${r.protocolId}) · conductor ${r.conductorSessionId ?? 'none'} · target ${target(r)} · ${stepCount(r.progress)}${r.parent ? ` · sub-run of ${r.parent.runId}/${r.parent.stepId}` : ''}`;

// `full`: the step detail, which prints the pending proof in full already.
function stepHints(s, { full = false } = {}) {
  const lines = [];
  if (s.condition?.state === 'skipped') lines.push(`  not applicable: ${s.condition.decisionTitle} chose ${s.condition.optionLabel}`);
  if (s.condition?.state === 'pending') lines.push(`  waiting on decision ${s.condition.decisionId}`);
  if (s.decision) {
    lines.push(`  decision (${s.decision.decider}): options ${optionList(s.decision.options, '=', ', ')}; chosen: ${s.decision.chosen ?? 'none'}`);
    if (s.submission?.option !== undefined) lines.push(`  proposed: ${s.submission.option}`);
  }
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
  if (run.params.length) lines.push(`params: ${run.params.map((d) => `${d.id}=${JSON.stringify(d.value)}`).join(', ')}`);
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
  const opt = (e.submission ?? e.signoff)?.option;
  if (opt !== undefined) lines.push(`    option: ${opt}`);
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
  const chose = step.decision?.chosen ? ` · chose ${step.decision.chosen}` : '';
  return `step ${step.id}: ${step.status}${check}${child}${chose} · run ${run.status} (${stepCount(run.progress)})`;
}
