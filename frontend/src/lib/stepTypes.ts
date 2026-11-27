import type { Decider, StepDef, StepType } from './types.ts';

export type TypeField = 'items' | 'command' | 'quorum' | 'protocolId' | 'decision' | null;

export interface StepTypeInfo {
  label: string;
  /** Whether the validator accepts `artifactsRequired: true` on this type. */
  allowsArtifactsRequired: boolean;
  /** The type-specific field of a StepDef, or null. */
  field: TypeField;
  /** The type's field, freshly blank, to merge into a StepDef. */
  blank: () => Partial<StepDef>;
}

export const STEP_TYPE_INFO: Record<StepType, StepTypeInfo> = {
  freeform: { label: 'Freeform', allowsArtifactsRequired: true, field: null, blank: () => ({}) },
  checklist: { label: 'Checklist', allowsArtifactsRequired: true, field: 'items', blank: () => ({ items: [{ id: 'item', text: 'Item 1' }] }) },
  human: { label: 'Human sign-off', allowsArtifactsRequired: true, field: null, blank: () => ({}) },
  command: { label: 'Command check', allowsArtifactsRequired: false, field: 'command', blank: () => ({ command: { shell: '', project: null, worktree: null, timeoutMs: null } }) },
  quorum: { label: 'Quorum', allowsArtifactsRequired: true, field: 'quorum', blank: () => ({ quorum: { required: 1, of: 1 } }) },
  subprotocol: { label: 'Sub-protocol', allowsArtifactsRequired: false, field: 'protocolId', blank: () => ({ protocolId: '' }) },
  decision: {
    label: 'Decision',
    allowsArtifactsRequired: true,
    field: 'decision',
    blank: () => ({ decision: { question: '', decider: 'human', options: [{ id: 'option-a', label: 'Option A' }, { id: 'option-b', label: 'Option B' }] } }),
  },
};

/** Who records a decision, as the editor offers it (the backend's `DECIDERS`). */
export const DECIDER_LABELS: Record<Decider, string> = { human: 'Human, in this page', worker: 'Worker, over MCP' };

export const STEP_TYPES = Object.keys(STEP_TYPE_INFO) as StepType[];
