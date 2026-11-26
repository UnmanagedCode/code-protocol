import { slugify } from './slug.ts';
import { STEP_TYPE_INFO } from './stepTypes.ts';
import type { PhaseDef, Protocol, StepDef, StepType } from './types.ts';

// The editor's model and its pure operations. Each operation returns a new Draft and
// keeps the structure the validator checks cheaply (no dangling, self or cross-phase
// dependency; the type's field matches its type); every other rule is the server's.

export interface Draft { name: string; description: string; phases: PhaseDef[] }

const without = <T,>(list: readonly T[], i: number): T[] => list.filter((_, k) => k !== i);
const swap = <T,>(list: readonly T[], i: number, j: number): T[] => {
  if (j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
};
const mapAt = <T,>(list: readonly T[], i: number, fn: (x: T) => T): T[] => list.map((x, k) => (k === i ? fn(x) : x));

/** Every phase and step id in the draft. */
export function idsInUse(d: Draft): Set<string> {
  return new Set(d.phases.flatMap((p) => [p.id, ...p.steps.map((s) => s.id)]));
}

const newStep = (d: Draft, title: string): StepDef => ({
  id: slugify(title, idsInUse(d), 'step'), title, dod: '', type: 'freeform', dependsOn: [], artifactsRequired: false,
});

/** A new protocol: one phase holding one freeform step. */
export function newDraft(): Draft {
  const base: Draft = { name: '', description: '', phases: [] };
  const phase: PhaseDef = { id: 'phase-1', title: 'Phase 1', steps: [] };
  const withPhase = { ...base, phases: [phase] };
  return { ...withPhase, phases: [{ ...phase, steps: [newStep(withPhase, 'Step 1')] }] };
}

export function fromProtocol(p: Pick<Protocol, 'name' | 'description' | 'phases'>): Draft {
  return structuredClone({ name: p.name, description: p.description, phases: p.phases });
}

/** The request body: the schema's keys only, each step with just its own type's field. */
export function toBody(d: Draft): { name: string; description: string; phases: PhaseDef[] } {
  return {
    name: d.name,
    description: d.description,
    phases: d.phases.map((p) => ({
      id: p.id,
      title: p.title,
      ...(p.description !== undefined ? { description: p.description } : {}),
      steps: p.steps.map((s) => {
        const field = STEP_TYPE_INFO[s.type].field;
        const out: StepDef = { id: s.id, title: s.title, dod: s.dod, type: s.type, dependsOn: [...s.dependsOn], artifactsRequired: s.artifactsRequired };
        if (field === 'items') out.items = s.items?.map((i) => ({ id: i.id, text: i.text }));
        if (field === 'command' && s.command) {
          out.command = { shell: s.command.shell, project: s.command.project || null, worktree: s.command.worktree || null, timeoutMs: s.command.timeoutMs ?? null };
        }
        if (field === 'quorum' && s.quorum) out.quorum = { required: s.quorum.required, of: s.quorum.of };
        if (field === 'protocolId') out.protocolId = s.protocolId ?? '';
        return out;
      }),
    })),
  };
}

// ---- phases ----
export function addPhase(d: Draft): Draft {
  const n = d.phases.length + 1;
  const title = `Phase ${n}`;
  const phase: PhaseDef = { id: slugify(title, idsInUse(d), 'phase'), title, steps: [] };
  const withPhase = { ...d, phases: [...d.phases, phase] };
  const step = newStep(withPhase, 'Step 1');
  return { ...withPhase, phases: [...d.phases, { ...phase, steps: [step] }] };
}
export function removePhase(d: Draft, pi: number): Draft {
  return d.phases.length <= 1 ? d : { ...d, phases: without(d.phases, pi) };
}
export function movePhase(d: Draft, pi: number, delta: -1 | 1): Draft {
  return { ...d, phases: swap(d.phases, pi, pi + delta) };
}
export function setPhase(d: Draft, pi: number, patch: Partial<Pick<PhaseDef, 'id' | 'title' | 'description'>>): Draft {
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, ...patch })) };
}

// ---- steps ----
export function addStep(d: Draft, pi: number): Draft {
  const count = d.phases[pi]!.steps.length + 1;
  const step = newStep(d, `Step ${count}`);
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: [...p.steps, step] })) };
}
/** Removes a step and strips its id from every `dependsOn`. */
export function removeStep(d: Draft, pi: number, si: number): Draft {
  const phase = d.phases[pi]!;
  if (phase.steps.length <= 1) return d;
  const gone = phase.steps[si]!.id;
  return {
    ...d,
    phases: mapAt(d.phases, pi, (p) => ({
      ...p,
      steps: without(p.steps, si).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((x) => x !== gone) })),
    })),
  };
}
export function moveStep(d: Draft, pi: number, si: number, delta: -1 | 1): Draft {
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: swap(p.steps, si, si + delta) })) };
}
/**
 * Moves a step to the end of another phase. Dependencies stay inside one phase, so the step's own
 * `dependsOn` is cleared and its id is stripped from its old phase's steps.
 */
export function moveStepToPhase(d: Draft, pi: number, si: number, toPi: number): Draft {
  if (pi === toPi || d.phases[pi]!.steps.length <= 1) return d;
  const step = d.phases[pi]!.steps[si]!;
  return {
    ...d,
    phases: d.phases.map((p, k) => {
      if (k === pi) return { ...p, steps: without(p.steps, si).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((x) => x !== step.id) })) };
      if (k === toPi) return { ...p, steps: [...p.steps, { ...step, dependsOn: [] }] };
      return p;
    }),
  };
}
export function setStep(d: Draft, pi: number, si: number, patch: Partial<StepDef>): Draft {
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: mapAt(p.steps, si, (s) => ({ ...s, ...patch })) })) };
}
/** Renames a step id and rewrites every reference to it. A blank or already-used id is ignored. */
export function renameStepId(d: Draft, pi: number, si: number, next: string): Draft {
  const old = d.phases[pi]!.steps[si]!.id;
  if (next === old || next === '' || idsInUse(d).has(next)) return d;
  return {
    ...d,
    phases: d.phases.map((p, k) => ({
      ...p,
      steps: p.steps.map((s, j) => ({
        ...s,
        id: k === pi && j === si ? next : s.id,
        dependsOn: s.dependsOn.map((x) => (x === old ? next : x)),
      })),
    })),
  };
}
/** Swaps the type's field: the old one is dropped, the new type's blank is added. */
export function setStepType(d: Draft, pi: number, si: number, type: StepType): Draft {
  const step = d.phases[pi]!.steps[si]!;
  if (step.type === type) return d;
  const { items: _i, command: _c, quorum: _q, protocolId: _p, ...rest } = step;
  const info = STEP_TYPE_INFO[type];
  return setStepWhole(d, pi, si, { ...rest, type, artifactsRequired: info.allowsArtifactsRequired ? step.artifactsRequired : false, ...info.blank() });
}
function setStepWhole(d: Draft, pi: number, si: number, step: StepDef): Draft {
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: mapAt(p.steps, si, () => step) })) };
}
export function toggleDependency(d: Draft, pi: number, si: number, depId: string): Draft {
  const step = d.phases[pi]!.steps[si]!;
  if (depId === step.id || !d.phases[pi]!.steps.some((s) => s.id === depId)) return d;
  const dependsOn = step.dependsOn.includes(depId) ? step.dependsOn.filter((x) => x !== depId) : [...step.dependsOn, depId];
  return setStep(d, pi, si, { dependsOn });
}

// ---- checklist items ----
const items = (d: Draft, pi: number, si: number) => d.phases[pi]!.steps[si]!.items ?? [];
export function addItem(d: Draft, pi: number, si: number): Draft {
  const list = items(d, pi, si);
  const id = slugify(`Item ${list.length + 1}`, new Set(list.map((i) => i.id)), 'item');
  return setStep(d, pi, si, { items: [...list, { id, text: `Item ${list.length + 1}` }] });
}
export function removeItem(d: Draft, pi: number, si: number, ii: number): Draft {
  const list = items(d, pi, si);
  return list.length <= 1 ? d : setStep(d, pi, si, { items: without(list, ii) });
}
export function moveItem(d: Draft, pi: number, si: number, ii: number, delta: -1 | 1): Draft {
  return setStep(d, pi, si, { items: swap(items(d, pi, si), ii, ii + delta) });
}
export function setItem(d: Draft, pi: number, si: number, ii: number, patch: { id?: string; text?: string }): Draft {
  return setStep(d, pi, si, { items: mapAt(items(d, pi, si), ii, (i) => ({ ...i, ...patch })) });
}
