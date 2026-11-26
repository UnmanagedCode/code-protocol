// TypeScript mirror of the views in docs/protocol.md → Views and Protocol definition schema.

export type StepType = 'freeform' | 'checklist' | 'human' | 'command' | 'quorum' | 'subprotocol';

export interface Actor { kind: 'human' | 'conductor' | 'worker' | 'plugin'; sessionId: string | null }

// ---- definitions ----
export interface ChecklistItemDef { id: string; text: string }
export interface CommandDef { shell: string; project: string | null; worktree: string | null; timeoutMs: number | null }
export interface QuorumDef { required: number; of: number }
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
}
export interface PhaseDef { id: string; title: string; description?: string; steps: StepDef[] }
export interface Protocol {
  id: string;
  revision: number;
  name: string;
  description: string;
  phases: PhaseDef[];
  createdAt: string;
  updatedAt: string;
}
export interface ProtocolSummary { id: string; name: string; description: string; phases: number; steps: number; revision: number; updatedAt: string }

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
export interface RunProgress { steps: number; stepsDone: number; phases: number; phasesComplete: number }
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

export type StepStatus = 'locked' | 'open' | 'in-progress' | 'proof-submitted' | 'done';
export type PhaseStatus = 'locked' | 'active' | 'complete';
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
  submission: Submission | null;
  signoff: Submission | null;
  lastCleared: LastCleared | null;
  items?: ItemView[];
  quorum?: { required: number; of: number; approvals: number; objections: number };
  attestations?: Attestation[];
  check?: CheckResult | null;
  childRunId?: string | null;
  trail?: TrailEntry[];
  trailDropped?: number;
}
export interface PhaseView { id: string; title: string; status: PhaseStatus; steps: StepView[] }
export interface RunView extends RunBrief { phases: PhaseView[]; definition?: { phases: PhaseDef[] } }
export interface Conductor { sessionId: string; displayLabel: string | null; status: string | null }

// ---- refusals ----
export interface ValidationError { path: string; code: string; message: string }

// ---- artifact input (sent) ----
export type ArtifactInput =
  | { path: string; lines?: string; project?: string; worktree?: string }
  | { content: string; label?: string };
