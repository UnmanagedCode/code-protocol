import type { Actor, CheckResult, ConditionView, Decider, Protocol, ProtocolSummary, RunBrief, RunView, StepView, Submission, TrailEntry } from '@/lib/types';

/** Maps a user-authored string; tests use it to set every user string to a payload. */
export type Text = (s: string) => string;
const same: Text = (s) => s;

export const HUMAN: Actor = { kind: 'human', sessionId: null };
export const CONDUCTOR: Actor = { kind: 'conductor', sessionId: 'c0nd0001' };
export const WORKER: Actor = { kind: 'worker', sessionId: 'w0rker0a' };
const AT = '2026-01-02T03:04:05.000Z';

export function protocol(t: Text = same, over: Partial<Protocol> = {}): Protocol {
  const step = (id: string, title: string, extra: object = {}) => ({ id, title: t(title), dod: t(`${title} is done`), type: 'freeform' as const, dependsOn: [] as string[], artifactsRequired: false, ...extra });
  return {
    id: 'p-0123456789',
    revision: 3,
    name: t('Release'),
    description: t('Ship it'),
    params: [],
    createdAt: AT,
    updatedAt: AT,
    phases: [
      { id: 'build', title: t('Build'), steps: [
        step('design', 'Design'),
        step('implement', 'Implement', { dependsOn: ['design'] }),
        step('tests', 'Tests', { type: 'command', dependsOn: ['implement'], command: { shell: t('true'), project: null, worktree: null, timeoutMs: null } }),
      ] },
      { id: 'ship', title: t('Ship'), steps: [
        step('approve', 'Approve', { type: 'human' }),
        step('checklist', 'Checklist', { type: 'checklist', items: [{ id: 'one', text: t('First') }, { id: 'two', text: t('Second') }] }),
      ] },
    ],
    ...over,
  };
}

export const summary = (t: Text = same, over: Partial<ProtocolSummary> = {}): ProtocolSummary => ({
  id: 'p-0123456789', name: t('Release'), description: t('Ship it'), params: [], phases: 2, steps: 5, revision: 3, updatedAt: AT, ...over,
});

export const brief = (t: Text = same, over: Partial<RunBrief> = {}): RunBrief => ({
  id: 'r-0123456789', title: t('Release 1.0'), protocolId: 'p-0123456789', protocolName: t('Release'), status: 'active',
  conductorSessionId: 'c0nd0001', project: t('demo'), worktree: null, parent: null,
  progress: { steps: 8, stepsDone: 2, phases: 2, phasesComplete: 1, stepsSkipped: 0, phasesSkipped: 0 }, createdAt: AT, completedAt: null, ...over,
});

export function submission(t: Text = same, over: Partial<Submission> = {}): Submission {
  return {
    proof: t('All good, see the diff'),
    artifacts: [
      { kind: 'file', project: t('demo'), worktree: t('wt'), path: t('src/app.ts'), lines: { start: 3, end: 9 }, snapshot: { text: t('const x = 1;'), truncated: true, capturedAt: AT } },
      { kind: 'content', label: t('Release notes'), text: t('Fixed things') },
    ],
    submittedBy: WORKER, submittedAt: AT, ...over,
  };
}

export const check = (t: Text = same, over: Partial<CheckResult> = {}): CheckResult => ({
  status: 'passed', command: t('npm test'), target: { project: t('demo'), worktree: null }, startedAt: AT, startedBy: HUMAN, finishedAt: AT,
  exitCode: 0, code: null, error: null, durationMs: 1234, stdoutTail: t('ok 1 - works'), stderrTail: t('warn: deprecated'), stdoutBytes: 2048, stderrBytes: 16,
  truncated: { stdout: true, stderr: false }, ...over,
});

const base = (id: string, title: string, type: StepView['type'], over: Partial<StepView> = {}): StepView => ({
  id, title, type, dod: '', status: 'open', locked: false, dependsOn: [], depsDone: true, artifactsRequired: false, when: null, condition: null,
  submission: null, signoff: null, lastCleared: null, ...over,
});

/** A run with every step type, a locked phase, evidence of every kind, and a trail with dropped entries. */
export function runView(t: Text = same, over: Partial<RunView> = {}): RunView {
  const trail: TrailEntry[] = [
    { at: AT, actor: WORKER, event: 'submitted', submission: { proofPreview: t('All good'), proofChars: 8, artifactCount: 2, artifacts: [{ kind: 'file', project: 'demo', worktree: null, path: t('src/app.ts'), lines: { start: 1, end: 2 }, snapshotChars: 12 }, { kind: 'content', label: t('Notes'), chars: 5 }], submittedBy: WORKER, submittedAt: AT } },
    { at: AT, actor: CONDUCTOR, event: 'rejected', reason: t('Needs more detail'), submission: { proofPreview: t('All good'), proofChars: 8, artifactCount: 0, artifacts: [], submittedBy: WORKER, submittedAt: AT } },
    { at: AT, actor: HUMAN, event: 'reopened', reason: t('Found a bug'), cascadeFrom: 'implement' },
    { at: AT, actor: { kind: 'plugin', sessionId: null }, event: 'check-finished', check: check(t, { stdoutTail: null, stderrTail: null }) },
    { at: AT, actor: { kind: 'plugin', sessionId: null }, event: 'notify-failed', text: t('A human signed off'), attempts: 3, lastError: t('cc unreachable') },
    { at: AT, actor: HUMAN, event: 'something-new' },
    { at: AT, actor: WORKER, event: 'attested', verdict: 'approve', note: t('Looks right') },
    { at: AT, actor: HUMAN, event: 'child-run-started', childRunId: 'r-aaaaaaaaaa' },
  ];
  const doneSubmission = submission(t, { acceptedBy: CONDUCTOR, acceptedAt: AT });
  const run: RunView = {
    ...brief(t),
    params: [],
    phases: [
      { id: 'build', title: t('Build'), status: 'active', when: null, condition: null, steps: [
        base('design', t('Design'), 'freeform', {
          status: 'done', dod: t('Design is done'), signoff: doneSubmission,
          lastCleared: { event: 'reopened', at: AT, by: HUMAN, submission: submission(t, { proof: t('Older proof') }) },
          trail, trailDropped: 4,
        }),
        base('implement', t('Implement'), 'freeform', { status: 'proof-submitted', dependsOn: ['design'], submission: submission(t), artifactsRequired: true, trail: [], trailDropped: 0 }),
        base('tests', t('Tests'), 'command', { status: 'open', dependsOn: ['implement'], depsDone: false, check: check(t), trail: [], trailDropped: 0 }),
        base('release', t('Release'), 'human', {
          status: 'done',
          signoff: submission(t, { proof: t('Signed off by me'), artifacts: [{ kind: 'content', label: t('Sign-off note'), text: t('All checked') }], submittedBy: HUMAN, acceptedBy: HUMAN, acceptedAt: AT }),
          trail: [], trailDropped: 0,
        }),
      ] },
      { id: 'ship', title: t('Ship'), status: 'locked', when: null, condition: null, steps: [
        base('approve', t('Approve'), 'human', { status: 'locked', locked: true, artifactsRequired: true, trail: [], trailDropped: 0 }),
        base('review', t('Review'), 'checklist', {
          status: 'in-progress', locked: true,
          items: [
            { id: 'one', text: t('First'), status: 'accepted', submission: submission(t, { proof: t('Item one proof'), artifacts: [], acceptedBy: CONDUCTOR, acceptedAt: AT }), lastCleared: null },
            { id: 'two', text: t('Second'), status: 'open', submission: null, lastCleared: { event: 'rejected', at: AT, by: CONDUCTOR, submission: submission(t, { proof: t('Item two old proof'), artifacts: [] }) } },
          ],
          trail: [], trailDropped: 0,
        }),
        base('vote', t('Vote'), 'quorum', {
          status: 'proof-submitted', locked: true, submission: submission(t, { proof: t('Please approve'), artifacts: [] }),
          quorum: { required: 2, of: 3, approvals: 1, objections: 1 },
          attestations: [{ actor: WORKER, verdict: 'approve', note: t('Looks right'), at: AT }, { actor: { kind: 'worker', sessionId: 'w0rker0b' }, verdict: 'object', note: null, at: AT }],
          trail: [], trailDropped: 0,
        }),
        base('child', t('Child'), 'subprotocol', { status: 'in-progress', locked: true, childRunId: 'r-aaaaaaaaaa', trail: [], trailDropped: 0 }),
      ] },
    ],
    ...over,
  };
  return run;
}

/** A run with no evidence: every step untouched. */
export function bareRun(over: Partial<RunView> = {}): RunView {
  return {
    ...brief(same, { progress: { steps: 2, stepsDone: 0, phases: 1, phasesComplete: 0, stepsSkipped: 0, phasesSkipped: 0 } }),
    params: [],
    phases: [{ id: 'only', title: 'Only', status: 'active', when: null, condition: null, steps: [
      base('human-step', 'Human step', 'human', { trail: [], trailDropped: 0 }),
      base('free', 'Free', 'freeform', { trail: [], trailDropped: 0 }),
    ] }],
    ...over,
  };
}

/**
 * A run that branches on decision `choose` (Alpha = a, Beta = b): Build holds the decision, `alpha-step` on a,
 * `beta-step` on b and an unconditioned `after`; phase Late applies on b only. `chosen` null: not decided yet.
 */
export function decisionRun(chosen: 'a' | 'b' | null, t: Text = same, decider: Decider = 'human'): RunView {
  const options = [{ id: 'a', label: t('Alpha') }, { id: 'b', label: t('Beta') }];
  const label = (o: string | null) => options.find((x) => x.id === o)?.label ?? null;
  const cond = (on: string): ConditionView => ({
    state: chosen === null ? 'pending' : chosen === on ? 'active' : 'skipped',
    decisionId: 'choose', decisionTitle: t('Choose'), option: chosen, optionLabel: label(chosen),
  });
  const branchStatus = (on: string): StepView['status'] => (chosen === null ? 'pending' : chosen === on ? 'open' : 'skipped');
  const doneDecision = chosen === null ? {} : {
    signoff: submission(t, { proof: t('Alpha is cheaper'), option: chosen, artifacts: [], submittedBy: HUMAN, acceptedBy: HUMAN, acceptedAt: AT }),
  };
  return {
    ...brief(t, { progress: { steps: 4 + 1, stepsDone: chosen ? 1 : 0, stepsSkipped: chosen === 'a' ? 2 : chosen === 'b' ? 1 : 0, phases: 2, phasesComplete: 0, phasesSkipped: chosen === 'a' ? 1 : 0 } }),
    params: [],
    phases: [
      { id: 'build', title: t('Build'), status: 'active', when: null, condition: null, steps: [
        base('choose', t('Choose'), 'decision', {
          status: chosen ? 'done' : 'open', ...doneDecision,
          decision: { question: t('Which way?'), decider, options, chosen },
          trail: [], trailDropped: 0,
        }),
        base('alpha-step', t('Alpha step'), 'freeform', { status: branchStatus('a'), when: { step: 'choose', options: ['a'] }, condition: cond('a'), trail: [], trailDropped: 0 }),
        base('beta-step', t('Beta step'), 'freeform', { status: branchStatus('b'), when: { step: 'choose', options: ['b'] }, condition: cond('b'), trail: [], trailDropped: 0 }),
        base('after', t('After'), 'freeform', { trail: [], trailDropped: 0 }),
      ] },
      { id: 'late', title: t('Late'), status: chosen === 'a' ? 'skipped' : 'locked', when: { step: 'choose', options: ['b'] }, condition: cond('b'), steps: [
        base('late-step', t('Late step'), 'freeform', { status: chosen === 'a' ? 'skipped' : chosen === null ? 'pending' : 'locked', locked: true, condition: cond('b'), trail: [], trailDropped: 0 }),
      ] },
    ],
  };
}

export const conductors = [{ sessionId: 'c0nd0001', displayLabel: 'Conductor', status: 'idle' }, { sessionId: 'c0nd0002', displayLabel: 'Other', status: 'busy' }];
