// TypeScript mirror of the views in docs/protocol.md → Views and Protocol definition schema.

export type StepType = 'freeform' | 'checklist' | 'human' | 'command' | 'quorum' | 'subprotocol' | 'decision';

export interface Actor { kind: 'human' | 'conductor' | 'worker' | 'plugin'; sessionId: string | null }

// ---- definitions ----
export interface ChecklistItemDef { id: string; text: string }
export interface CommandDef { shell: string; project: string | null; worktree: string | null; timeoutMs: number | null }
export interface QuorumDef { required: number; of: number }
export type Decider = 'human' | 'worker';
export interface DecisionOption { id: string; label: string }
export interface DecisionDef { question: string; decider: Decider; options: DecisionOption[] }
/** A step or phase applies only when decision `step` picked one of `options`. */
export interface Condition { step: string; options: string[] }
/** A run parameter a protocol declares; a supplied value must match `pattern` in full. */
export interface ParamDecl { id: string; label: string; pattern: string }
export interface StepDef {
  id: string;
  title: string;
  dod: string;
  type: StepType;
  dependsOn: string[];
  artifactsRequired: boolean;
  items?: ChecklistItemDef[];
  command?: CommandDef;
  quorum?: QuorumDef;
  protocolId?: string;
  decision?: DecisionDef;
  when?: Condition;
  /** Sub-protocol steps: the child's param id → literal or `{{parentParam}}` template. */
  params?: Record<string, string>;
}
export interface PhaseDef { id: string; title: string; description?: string; when?: Condition; steps: StepDef[] }
export interface Protocol {
  id: string;
  revision: number;
  name: string;
  description: string;
  params: ParamDecl[];
  phases: PhaseDef[];
  createdAt: string;
  updatedAt: string;
}
export interface ProtocolSummary { id: string; name: string; description: string; params: ParamDecl[]; phases: number; steps: number; revision: number; updatedAt: string }

// ---- evidence ----
export interface FileArtifact {
  kind: 'file';
  project: string | null;
  worktree: string | null;
  path: string;
  lines: { start: number; end: number } | null;
  snapshot: { text: string; truncated: boolean; capturedAt: string } | null;
}
export interface ContentArtifact { kind: 'content'; label: string; text: string }
export type ArtifactRecord = FileArtifact | ContentArtifact

export interface CheckResult {
  status: 'running' | 'passed' | 'failed';
  command: string;
  target: { project: string | null; worktree: string | null };
  startedAt: string;
  startedBy: Actor;
  finishedAt: string | null;
  exitCode: number | null;
  code: string | null;
  error: string | null;
  durationMs: number | null;
  stdoutTail: string | null;
  stderrTail: string | null;
  stdoutBytes: number;
  stderrBytes: number;
  truncated: { stdout: boolean; stderr: boolean };
}

export interface Submission {
  proof: string;
  artifacts: ArtifactRecord[];
  submittedBy: Actor;
  submittedAt: string;
  acceptedBy?: Actor;
  acceptedAt?: string;
  check?: CheckResult;
  option?: string;
}
export interface LastCleared { event: 'reopened' | 'rejected' | 'quorum-failed'; at: string; by: Actor; submission: Submission }

export interface ArtifactSummary {
  kind: 'file' | 'content';
  project?: string | null;
  worktree?: string | null;
  path?: string;
  lines?: { start: number; end: number } | null;
  snapshotChars?: number;
  label?: string;
  chars?: number;
}
export interface SubmissionSummary {
  proofPreview: string;
  proofChars: number;
  option?: string;
  artifactCount: number;
  artifacts: ArtifactSummary[];
  submittedBy: Actor;
  submittedAt: string;
  acceptedBy?: Actor;
  acceptedAt?: string;
  check?: CheckResult;
}

export interface TrailEntry {
  at: string;
  actor: Actor;
  event: string;
  itemId?: string;
  reason?: string;
  verdict?: string;
  note?: string;
  cascadeFrom?: string;
  childRunId?: string;
  command?: string;
  target?: { project: string | null; worktree: string | null };
  submission?: SubmissionSummary;
  signoff?: SubmissionSummary;
  check?: CheckResult;
  attestations?: { actor: Actor; verdict: string; at: string }[];
  text?: string;
  attempts?: number;
  lastError?: string;
}

// ---- runs ----
export interface RunProgress { steps: number; stepsDone: number; stepsSkipped: number; phases: number; phasesComplete: number; phasesSkipped: number }
export interface RunBrief {
  id: string;
  title: string;
  protocolId: string;
  protocolName: string;
  status: 'active' | 'done';
  conductorSessionId: string | null;
  project: string | null;
  worktree: string | null;
  parent: { runId: string; stepId: string } | null;
  progress: RunProgress;
  createdAt: string;
  completedAt: string | null;
}

export type StepStatus = 'locked' | 'pending' | 'skipped' | 'open' | 'in-progress' | 'proof-submitted' | 'done';
export type PhaseStatus = 'locked' | 'active' | 'complete' | 'skipped';
/** A resolved condition: the decision's title, and the option it chose (null while pending). */
export interface ConditionView { state: 'active' | 'pending' | 'skipped'; decisionId: string; decisionTitle: string; option: string | null; optionLabel: string | null }
export type ItemStatus = 'open' | 'proof-submitted' | 'accepted';

export interface ItemView { id: string; text: string; status: ItemStatus; submission: Submission | null; lastCleared: LastCleared | null }
export interface Attestation { actor: Actor; verdict: 'approve' | 'object'; note: string | null; at: string }

export interface StepView {
  id: string;
  title: string;
  type: StepType;
  dod: string;
  status: StepStatus;
  locked: boolean;
  dependsOn: string[];
  depsDone: boolean;
  artifactsRequired: boolean;
  when: Condition | null;
  condition: ConditionView | null;
  submission: Submission | null;
  signoff: Submission | null;
  lastCleared: LastCleared | null;
  decision?: DecisionDef & { chosen: string | null };
  items?: ItemView[];
  quorum?: { required: number; of: number; approvals: number; objections: number };
  attestations?: Attestation[];
  check?: CheckResult | null;
  childRunId?: string | null;
  trail?: TrailEntry[];
  trailDropped?: number;
}
export interface PhaseView { id: string; title: string; status: PhaseStatus; when: Condition | null; condition: ConditionView | null; steps: StepView[] }
export interface RunParamView { id: string; label: string; value: string }
export interface RunView extends RunBrief { params: RunParamView[]; phases: PhaseView[]; definition?: { phases: PhaseDef[] } }
export interface Conductor { sessionId: string; displayLabel: string | null; status: string | null }

// ---- refusals ----
export interface ValidationError { path: string; code: string; message: string }

// ---- artifact input (sent) ----
export type ArtifactInput =
  | { path: string; lines?: string; project?: string; worktree?: string }
  | { content: string; label?: string };
