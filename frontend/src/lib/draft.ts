import { slugify } from './slug.ts';
import { STEP_TYPE_INFO } from './stepTypes.ts';
import type { Condition, DecisionOption, ParamDecl, PhaseDef, Protocol, StepDef, StepType } from './types.ts';

// The editor's model and its pure operations. Each operation returns a new Draft and
// keeps the structure the validator checks cheaply (no dangling, self or cross-phase
// dependency; no condition naming a step that is not a decision, or an option it lacks;
// the type's field matches its type); every other rule (a condition naming a later
// decision, for one) is the server's.

export interface Draft { name: string; description: string; params: ParamDecl[]; phases: PhaseDef[] }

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
  const base: Draft = { name: '', description: '', params: [], phases: [] };
  const phase: PhaseDef = { id: 'phase-1', title: 'Phase 1', steps: [] };
  const withPhase = { ...base, phases: [phase] };
  return { ...withPhase, phases: [{ ...phase, steps: [newStep(withPhase, 'Step 1')] }] };
}

export function fromProtocol(p: Pick<Protocol, 'name' | 'description' | 'params' | 'phases'>): Draft {
  return structuredClone({ name: p.name, description: p.description, params: p.params, phases: p.phases });
}

/** The request body: the schema's keys only, each step with just its own type's field. */
export function toBody(d: Draft): { name: string; description: string; params: ParamDecl[]; phases: PhaseDef[] } {
  return {
    name: d.name,
    description: d.description,
    params: d.params.map((p) => ({ id: p.id, label: p.label, pattern: p.pattern })),
    phases: d.phases.map((p) => ({
      id: p.id,
      title: p.title,
      ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.when ? { when: copyWhen(p.when) } : {}),
      steps: p.steps.map((s) => {
        const field = STEP_TYPE_INFO[s.type].field;
        const out: StepDef = { id: s.id, title: s.title, dod: s.dod, type: s.type, dependsOn: [...s.dependsOn], artifactsRequired: s.artifactsRequired };
        if (s.when) out.when = copyWhen(s.when);
        if (field === 'items') out.items = s.items?.map((i) => ({ id: i.id, text: i.text }));
        if (field === 'command' && s.command) {
          out.command = { shell: s.command.shell, project: s.command.project || null, worktree: s.command.worktree || null, timeoutMs: s.command.timeoutMs ?? null };
        }
        if (field === 'quorum' && s.quorum) out.quorum = { required: s.quorum.required, of: s.quorum.of };
        if (field === 'protocolId') { out.protocolId = s.protocolId ?? ''; out.params = { ...s.params }; }
        if (field === 'decision' && s.decision) {
          out.decision = { question: s.decision.question, decider: s.decision.decider, options: s.decision.options.map((o) => ({ id: o.id, label: o.label })) };
        }
        return out;
      }),
    })),
  };
}

const copyWhen = (w: Condition): Condition => ({ step: w.step, options: [...w.options] });

// ---- params ----
export function addParam(d: Draft): Draft {
  const used = new Set(d.params.map((p) => p.id));
  let n = d.params.length + 1;
  while (used.has(`param-${n}`)) n++;
  return { ...d, params: [...d.params, { id: `param-${n}`, label: `Param ${n}`, pattern: '.+' }] };
}
export function setParam(d: Draft, i: number, patch: Partial<ParamDecl>): Draft {
  return { ...d, params: mapAt(d.params, i, (p) => ({ ...p, ...patch })) };
}
export function removeParam(d: Draft, i: number): Draft {
  return { ...d, params: without(d.params, i) };
}

// ---- conditions ----
const allSteps = (d: Draft) => d.phases.flatMap((p) => p.steps);
const decisionById = (d: Draft, id: string) => allSteps(d).find((s) => s.id === id && s.type === 'decision');

/** Drops every condition naming a step that is not a decision, and every option that decision lacks. */
function pruneConditions(d: Draft): Draft {
  const prune = (w: Condition | undefined): Condition | undefined => {
    if (!w) return undefined;
    const dec = decisionById(d, w.step);
    if (!dec) return undefined;
    const known = new Set((dec.decision?.options ?? []).map((o) => o.id));
    const options = w.options.filter((o) => known.has(o));
    return options.length > 0 ? { step: w.step, options } : undefined;
  };
  const withWhen = <T extends { when?: Condition }>(x: T): T => {
    const when = prune(x.when);
    if (when && x.when && when.options.length === x.when.options.length) return x;
    const { when: _w, ...rest } = x;
    return (when ? { ...rest, when } : rest) as T;
  };
  return { ...d, phases: d.phases.map((p) => withWhen({ ...p, steps: p.steps.map(withWhen) })) };
}

/** The decision steps a condition at (pi, si) may name: every one in an earlier phase, then, with `si`, the earlier ones of phase `pi`. */
export function decisionsBefore(d: Draft, pi: number, si?: number): StepDef[] {
  const out: StepDef[] = [];
  d.phases.forEach((p, k) => p.steps.forEach((s, j) => {
    if (s.type === 'decision' && (k < pi || (k === pi && si !== undefined && j < si))) out.push(s);
  }));
  return out;
}

export function setStepCondition(d: Draft, pi: number, si: number, when: Condition | null): Draft {
  const { when: _w, ...rest } = d.phases[pi]!.steps[si]!;
  return setStepWhole(d, pi, si, when ? { ...rest, when: copyWhen(when) } : rest);
}
export function setPhaseCondition(d: Draft, pi: number, when: Condition | null): Draft {
  return {
    ...d,
    phases: mapAt(d.phases, pi, (p) => {
      const { when: _w, ...rest } = p;
      return when ? { ...rest, when: copyWhen(when) } : rest;
    }),
  };
}
/** Adds or removes one option of a condition; unchecking its last option changes nothing ("Always" clears a condition). */
const toggled = (w: Condition, optionId: string): Condition | null => {
  if (!w.options.includes(optionId)) return { step: w.step, options: [...w.options, optionId] };
  return w.options.length > 1 ? { step: w.step, options: w.options.filter((o) => o !== optionId) } : null;
};
export function toggleStepConditionOption(d: Draft, pi: number, si: number, optionId: string): Draft {
  const w = d.phases[pi]!.steps[si]!.when;
  const next = w ? toggled(w, optionId) : null;
  return next ? setStepCondition(d, pi, si, next) : d;
}
export function togglePhaseConditionOption(d: Draft, pi: number, optionId: string): Draft {
  const w = d.phases[pi]!.when;
  const next = w ? toggled(w, optionId) : null;
  return next ? setPhaseCondition(d, pi, next) : d;
}

/** The steps of `steps` after `head` conditioned on it, directly or through a nested decision among them. */
function branchMembers(steps: readonly StepDef[], head: number): Set<number> {
  const ids = new Set([steps[head]!.id]);
  const members = new Set<number>();
  steps.forEach((s, j) => {
    if (j > head && s.when && ids.has(s.when.step)) { members.add(j); ids.add(s.id); }
  });
  return members;
}

/**
 * A new freeform step on the branch `optionId` of decision `decisionId`, placed after the last step of phase `pi` that
 * is the decision or on its branch (at the end of the phase when the decision is in another phase).
 */
export function addStepToBranch(d: Draft, pi: number, decisionId: string, optionId: string): Draft {
  const steps = d.phases[pi]!.steps;
  const head = steps.findIndex((s) => s.id === decisionId);
  const at = head < 0 ? steps.length : Math.max(head, ...branchMembers(steps, head)) + 1;
  const step: StepDef = { ...newStep(d, `Step ${steps.length + 1}`), when: { step: decisionId, options: [optionId] } };
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: [...p.steps.slice(0, at), step, ...p.steps.slice(at)] })) };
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
  return d.phases.length <= 1 ? d : pruneConditions({ ...d, phases: without(d.phases, pi) });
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
  return pruneConditions({
    ...d,
    phases: mapAt(d.phases, pi, (p) => ({
      ...p,
      steps: without(p.steps, si).map((s) => ({ ...s, dependsOn: s.dependsOn.filter((x) => x !== gone) })),
    })),
  });
}

// A step's container is the decision its condition names (null: top level). Its unit is itself plus, for a decision,
// its branch members later in the phase. Steps move as units among the units of their own container.
const containerOf = (d: Draft, s: StepDef) => (s.when && decisionById(d, s.when.step) ? s.when.step : null);
function siblingUnits(d: Draft, pi: number, si: number): { units: number[][]; at: number } {
  const steps = d.phases[pi]!.steps;
  const c = containerOf(d, steps[si]!);
  const units: number[][] = [];
  let at = -1;
  steps.forEach((s, j) => {
    if (containerOf(d, s) !== c) return;
    if (j === si) at = units.length;
    units.push([j, ...(s.type === 'decision' ? branchMembers(steps, j) : [])]);
  });
  return { units, at };
}
/** Whether moveStep(d, pi, si, delta) changes anything: there is a sibling unit on that side. */
export function canMoveStep(d: Draft, pi: number, si: number, delta: -1 | 1): boolean {
  const { units, at } = siblingUnits(d, pi, si);
  return at + delta >= 0 && at + delta < units.length;
}
/**
 * Swaps the step's unit (a decision moves with its branch) with the previous (-1) or next (1) unit of the same
 * container. Every other step keeps its place, and a step never moves above its own decision.
 */
export function moveStep(d: Draft, pi: number, si: number, delta: -1 | 1): Draft {
  const { units, at } = siblingUnits(d, pi, si);
  const other = units[at + delta];
  if (at < 0 || !other) return d;
  const [first, second] = delta < 0 ? [units[at]!, other] : [other, units[at]!];
  const steps = d.phases[pi]!.steps;
  const slots = [...first, ...second].sort((a, b) => a - b);
  const order = [...first.sort((a, b) => a - b), ...second.sort((a, b) => a - b)];
  const next = [...steps];
  slots.forEach((slot, k) => { next[slot] = steps[order[k]!]!; });
  return { ...d, phases: mapAt(d.phases, pi, (p) => ({ ...p, steps: next })) };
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
  // A different child protocol declares different params: the old mapping no longer applies.
  if (patch.protocolId !== undefined && patch.params === undefined && patch.protocolId !== d.phases[pi]!.steps[si]!.protocolId) patch = { ...patch, params: {} };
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
      ...(p.when?.step === old ? { when: { ...p.when, step: next } } : {}),
      steps: p.steps.map((s, j) => ({
        ...s,
        id: k === pi && j === si ? next : s.id,
        dependsOn: s.dependsOn.map((x) => (x === old ? next : x)),
        ...(s.when?.step === old ? { when: { ...s.when, step: next } } : {}),
      })),
    })),
  };
}
/** Swaps the type's field: the old one is dropped, the new type's blank is added. */
export function setStepType(d: Draft, pi: number, si: number, type: StepType): Draft {
  const step = d.phases[pi]!.steps[si]!;
  if (step.type === type) return d;
  const { items: _i, command: _c, quorum: _q, protocolId: _p, decision: _d, params: _m, ...rest } = step;
  const info = STEP_TYPE_INFO[type];
  return pruneConditions(setStepWhole(d, pi, si, { ...rest, type, artifactsRequired: info.allowsArtifactsRequired ? step.artifactsRequired : false, ...info.blank() }));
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

// ---- decision options ----
const options = (d: Draft, pi: number, si: number) => d.phases[pi]!.steps[si]!.decision?.options ?? [];
const setOptions = (d: Draft, pi: number, si: number, list: DecisionOption[]) => {
  const dec = d.phases[pi]!.steps[si]!.decision!;
  return setStep(d, pi, si, { decision: { ...dec, options: list } });
};
export function addOption(d: Draft, pi: number, si: number): Draft {
  const list = options(d, pi, si);
  const label = `Option ${list.length + 1}`;
  return setOptions(d, pi, si, [...list, { id: slugify(label, new Set(list.map((o) => o.id)), 'option'), label }]);
}
/** Removes an option (a decision keeps at least two) and every condition's reference to it. */
export function removeOption(d: Draft, pi: number, si: number, oi: number): Draft {
  const list = options(d, pi, si);
  return list.length <= 2 ? d : pruneConditions(setOptions(d, pi, si, without(list, oi)));
}
export function moveOption(d: Draft, pi: number, si: number, oi: number, delta: -1 | 1): Draft {
  return setOptions(d, pi, si, swap(options(d, pi, si), oi, oi + delta));
}
/**
 * Sets an option's label and/or id. A new id rewrites every condition naming (this decision, old id); a blank or
 * already-used id is ignored.
 */
export function setOption(d: Draft, pi: number, si: number, oi: number, patch: { id?: string; label?: string }): Draft {
  const list = options(d, pi, si);
  const old = list[oi]!.id;
  const idOk = patch.id !== undefined && patch.id !== '' && patch.id !== old && !list.some((o) => o.id === patch.id);
  const next = mapAt(list, oi, (o) => ({ ...o, ...(patch.label !== undefined ? { label: patch.label } : {}), ...(idOk ? { id: patch.id! } : {}) }));
  const out = setOptions(d, pi, si, next);
  if (!idOk) return out;
  const decisionId = d.phases[pi]!.steps[si]!.id;
  const rename = <T extends { when?: Condition }>(x: T): T => (x.when?.step === decisionId
    ? { ...x, when: { step: decisionId, options: x.when.options.map((o) => (o === old ? patch.id! : o)) } }
    : x);
  return { ...out, phases: out.phases.map((p) => rename({ ...p, steps: p.steps.map(rename) })) };
}
