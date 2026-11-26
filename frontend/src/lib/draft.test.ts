import { describe, expect, it } from 'vitest';
import {
  addItem, addPhase, addStep, fromProtocol, idsInUse, moveItem, movePhase, moveStep, moveStepToPhase, newDraft, removeItem, removePhase,
  removeStep, renameStepId, setItem, setPhase, setStep, setStepType, toBody, toggleDependency, type Draft,
} from './draft.ts';
import { STEP_TYPE_INFO } from './stepTypes.ts';

const step = (id: string, dependsOn: string[] = []) => ({ id, title: id, dod: '', type: 'freeform' as const, dependsOn, artifactsRequired: false });
const base = (): Draft => ({
  name: 'P',
  description: '',
  phases: [
    { id: 'build', title: 'Build', steps: [step('design'), step('implement', ['design']), step('tests', ['implement', 'design'])] },
    { id: 'ship', title: 'Ship', steps: [step('approve')] },
  ],
});
const deps = (d: Draft, pi: number) => Object.fromEntries(d.phases[pi]!.steps.map((s) => [s.id, s.dependsOn]));

// Invariant: the editor's own operations never leave a dangling, self or cross-phase dependency, or a type field that does not match the type.
describe('draft operations', () => {
  it('a new draft is one phase with one freeform step', () => {
    const d = newDraft();
    expect(d.phases).toHaveLength(1);
    expect(d.phases[0]!.steps).toHaveLength(1);
    expect(d.phases[0]!.steps[0]!.type).toBe('freeform');
  });

  it('removeStep strips the id from every dependsOn and refuses to empty a phase', () => {
    const d = removeStep(base(), 0, 0);
    expect(d.phases[0]!.steps.map((s) => s.id)).toEqual(['implement', 'tests']);
    expect(deps(d, 0)).toEqual({ implement: [], tests: ['implement'] });
    const one = removeStep(base(), 1, 0);
    expect(one.phases[1]!.steps).toHaveLength(1);
  });

  it('moveStepToPhase clears the step’s own dependsOn, strips it from its old phase and appends it to the new one', () => {
    const d = moveStepToPhase(base(), 0, 1, 1);
    expect(d.phases[0]!.steps.map((s) => s.id)).toEqual(['design', 'tests']);
    expect(deps(d, 0)).toEqual({ design: [], tests: ['design'] });
    expect(d.phases[1]!.steps.map((s) => s.id)).toEqual(['approve', 'implement']);
    expect(deps(d, 1).implement).toEqual([]);
    expect(moveStepToPhase(base(), 0, 0, 0)).toEqual(base());
    expect(moveStepToPhase(base(), 1, 0, 0).phases[1]!.steps).toHaveLength(1);
  });

  it('renameStepId rewrites every reference, and ignores a blank or already-used id', () => {
    const d = renameStepId(base(), 0, 0, 'plan');
    expect(deps(d, 0)).toEqual({ plan: [], implement: ['plan'], tests: ['implement', 'plan'] });
    expect(renameStepId(base(), 0, 0, '')).toEqual(base());
    expect(renameStepId(base(), 0, 0, 'approve')).toEqual(base());
    expect(renameStepId(base(), 0, 0, 'build')).toEqual(base());
  });

  it('setStepType drops the previous type field, adds the new blank and clears artifactsRequired where the type forbids it', () => {
    let d = setStep(base(), 0, 0, { artifactsRequired: true });
    d = setStepType(d, 0, 0, 'checklist');
    expect(d.phases[0]!.steps[0]).toMatchObject({ type: 'checklist', artifactsRequired: true, items: expect.any(Array) });
    d = setStepType(d, 0, 0, 'command');
    const s = d.phases[0]!.steps[0]!;
    expect(s).toMatchObject({ type: 'command', artifactsRequired: false, command: { shell: '', project: null, worktree: null, timeoutMs: null } });
    expect(s.items).toBeUndefined();
    d = setStepType(d, 0, 0, 'quorum');
    expect(d.phases[0]!.steps[0]!.command).toBeUndefined();
    expect(d.phases[0]!.steps[0]!.quorum).toEqual({ required: 1, of: 1 });
    d = setStepType(d, 0, 0, 'subprotocol');
    expect(d.phases[0]!.steps[0]).toMatchObject({ protocolId: '', artifactsRequired: false });
    expect(d.phases[0]!.steps[0]!.quorum).toBeUndefined();
    expect(setStepType(d, 0, 0, 'subprotocol')).toBe(d);
    expect(d.phases[0]!.steps[0]!.dependsOn).toEqual([]);
  });

  it('every type’s info agrees with the field setStepType installs', () => {
    for (const [type, info] of Object.entries(STEP_TYPE_INFO)) {
      const s = setStepType(base(), 0, 0, type as keyof typeof STEP_TYPE_INFO).phases[0]!.steps[0]!;
      const present = (['items', 'command', 'quorum', 'protocolId'] as const).filter((k) => s[k] !== undefined);
      expect(present).toEqual(info.field ? [info.field] : []);
    }
  });

  it('toggleDependency adds and removes a same-phase dependency, never itself or another phase’s step', () => {
    let d = toggleDependency(base(), 0, 0, 'tests');
    expect(deps(d, 0).design).toEqual(['tests']);
    d = toggleDependency(d, 0, 0, 'tests');
    expect(deps(d, 0).design).toEqual([]);
    expect(toggleDependency(base(), 0, 0, 'design')).toEqual(base());
    expect(toggleDependency(base(), 0, 0, 'approve')).toEqual(base());
  });

  it('adds phases and steps with ids unused anywhere in the draft', () => {
    let d = base();
    d = setPhase(d, 1, { id: 'step-1' });
    d = addStep(d, 0);
    d = addPhase(d);
    d = addPhase(d);
    const ids = d.phases.flatMap((p) => [p.id, ...p.steps.map((s) => s.id)]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(d.phases.every((p) => p.steps.length >= 1)).toBe(true);
    expect(idsInUse(d).size).toBe(ids.length);
  });

  it('moves and removes phases and steps, keeping at least one phase', () => {
    expect(movePhase(base(), 0, 1).phases.map((p) => p.id)).toEqual(['ship', 'build']);
    expect(movePhase(base(), 0, -1)).toEqual(base());
    expect(moveStep(base(), 0, 0, 1).phases[0]!.steps.map((s) => s.id)).toEqual(['implement', 'design', 'tests']);
    expect(moveStep(base(), 0, 2, 1)).toEqual(base());
    expect(removePhase(base(), 0).phases.map((p) => p.id)).toEqual(['ship']);
    expect(removePhase(removePhase(base(), 0), 0).phases).toHaveLength(1);
  });

  it('adds, removes, reorders and edits checklist items with ids unique in the step, keeping at least one', () => {
    let d = setStepType(base(), 0, 0, 'checklist');
    d = addItem(addItem(d, 0, 0), 0, 0);
    const ids = d.phases[0]!.steps[0]!.items!.map((i) => i.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    d = setItem(d, 0, 0, 0, { text: 'first' });
    d = moveItem(d, 0, 0, 0, 1);
    expect(d.phases[0]!.steps[0]!.items![1]!.text).toBe('first');
    d = removeItem(removeItem(removeItem(d, 0, 0, 0), 0, 0, 0), 0, 0, 0);
    expect(d.phases[0]!.steps[0]!.items).toHaveLength(1);
  });

  it('operations never mutate their input', () => {
    const d = base();
    const copy = structuredClone(d);
    removeStep(d, 0, 0); moveStepToPhase(d, 0, 1, 1); renameStepId(d, 0, 0, 'z'); setStepType(d, 0, 0, 'quorum'); addPhase(d);
    expect(d).toEqual(copy);
  });
});

describe('toBody / fromProtocol', () => {
  it('sends the schema’s keys only, and just the step’s own type field', () => {
    let d = setStepType(base(), 0, 0, 'command');
    d = setStep(d, 0, 0, { command: { shell: 'true', project: '', worktree: '', timeoutMs: null } });
    const body = toBody({ ...d, phases: d.phases.map((p) => ({ ...p, extra: 1 })) as Draft['phases'] });
    expect(Object.keys(body).sort()).toEqual(['description', 'name', 'phases']);
    expect(Object.keys(body.phases[0]!).sort()).toEqual(['id', 'steps', 'title']);
    expect(body.phases[0]!.steps[0]!.command).toEqual({ shell: 'true', project: null, worktree: null, timeoutMs: null });
    expect(body.phases[0]!.steps[1]).not.toHaveProperty('command');
  });

  it('fromProtocol copies a stored record without its metadata and without sharing structure', () => {
    const rec = { id: 'p-1', revision: 3, createdAt: 'x', updatedAt: 'y', ...base() };
    const d = fromProtocol(rec);
    expect(Object.keys(d).sort()).toEqual(['description', 'name', 'phases']);
    d.phases[0]!.steps[0]!.title = 'changed';
    expect(rec.phases[0]!.steps[0]!.title).toBe('design');
  });
});
