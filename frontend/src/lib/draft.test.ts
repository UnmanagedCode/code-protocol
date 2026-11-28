import { describe, expect, it } from 'vitest';
import {
  addItem, addParam, addPhase, addStep, fromProtocol, idsInUse, moveItem, movePhase, moveStep, moveStepToPhase, newDraft, removeItem, removePhase,
  removeParam, removeStep, renameStepId, setItem, setParam, setPhase, setStep, setStepType, toBody, toggleDependency, type Draft,
  addOption, addStepToBranch, canMoveStep, decisionsBefore, moveOption, removeOption, setOption, setPhaseCondition, setStepCondition,
  togglePhaseConditionOption, toggleStepConditionOption,
} from './draft.ts';
import type { StepDef } from './types.ts';
import { STEP_TYPE_INFO } from './stepTypes.ts';

const step = (id: string, dependsOn: string[] = []) => ({ id, title: id, dod: '', type: 'freeform' as const, dependsOn, artifactsRequired: false });
const base = (): Draft => ({
  name: 'P',
  description: '',
  params: [],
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
      const present = (['items', 'command', 'quorum', 'protocolId', 'decision'] as const).filter((k) => s[k] !== undefined);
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
    expect(Object.keys(body).sort()).toEqual(['description', 'name', 'params', 'phases']);
    expect(Object.keys(body.phases[0]!).sort()).toEqual(['id', 'steps', 'title']);
    expect(body.phases[0]!.steps[0]!.command).toEqual({ shell: 'true', project: null, worktree: null, timeoutMs: null });
    expect(body.phases[0]!.steps[1]).not.toHaveProperty('command');
  });

  it('fromProtocol copies a stored record without its metadata and without sharing structure', () => {
    const rec = { id: 'p-1', revision: 3, createdAt: 'x', updatedAt: 'y', ...base() };
    const d = fromProtocol(rec);
    expect(Object.keys(d).sort()).toEqual(['description', 'name', 'params', 'phases']);
    d.phases[0]!.steps[0]!.title = 'changed';
    expect(rec.phases[0]!.steps[0]!.title).toBe('design');
  });
});

describe('params', () => {
  const sub = (): Draft => {
    let d = setStepType(base(), 0, 0, 'subprotocol');
    d = setStep(d, 0, 0, { protocolId: 'p-1', params: { n: '{{ticket}}' } });
    return addParam(addParam(d));
  };

  it('addParam never reuses an id in use; setParam edits one param and removeParam drops it', () => {
    let d = addParam(addParam(base()));
    expect(d.params.map((p) => p.id)).toEqual(['param-1', 'param-2']);
    d = addParam(removeParam(d, 0));
    expect(d.params.map((p) => p.id)).toEqual(['param-2', 'param-3']);
    d = setParam(setParam(d, 1, { label: 'L' }), 1, { pattern: '[0-9]+' });
    expect(d.params[1]).toMatchObject({ id: 'param-3', label: 'L', pattern: '[0-9]+' });
    expect(d.params[0]).toMatchObject({ id: 'param-2' });
  });

  it('toBody and fromProtocol round-trip the declarations and a sub-protocol step’s mapping', () => {
    const d = setParam(sub(), 0, { id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' });
    const body = toBody(d);
    expect(body.params[0]).toEqual({ id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' });
    expect(body.phases[0]!.steps[0]!.params).toEqual({ n: '{{ticket}}' });
    expect(body.phases[0]!.steps[1]).not.toHaveProperty('params');
    const back = fromProtocol({ ...body, params: body.params });
    expect(toBody(back)).toEqual(body);
    back.phases[0]!.steps[0]!.params!.n = 'changed';
    expect(body.phases[0]!.steps[0]!.params!.n).toBe('{{ticket}}');
  });

  it('changing the sub-protocol clears the mapping, and leaving the subprotocol type drops it', () => {
    const d = sub();
    expect(setStep(d, 0, 0, { protocolId: 'p-1' }).phases[0]!.steps[0]!.params).toEqual({ n: '{{ticket}}' });
    expect(setStep(d, 0, 0, { protocolId: 'p-2' }).phases[0]!.steps[0]!.params).toEqual({});
    expect(setStepType(d, 0, 0, 'freeform').phases[0]!.steps[0]).not.toHaveProperty('params');
  });
});

// ---- decisions and conditions ----
const dec = (id: string, options = ['a', 'b'], when?: [string, ...string[]]): StepDef => ({
  ...step(id), type: 'decision', decision: { question: 'q', decider: 'human', options: options.map((o) => ({ id: o, label: o.toUpperCase() })) },
  ...(when ? { when: { step: when[0], options: when.slice(1) } } : {}),
});
const on = (id: string, d: string, ...options: string[]): StepDef => ({ ...step(id), when: { step: d, options } });
const branchy = (): Draft => ({
  name: 'B',
  description: '',
  params: [],
  phases: [
    { id: 'p1', title: 'P1', steps: [step('pre'), dec('dd'), on('sa', 'dd', 'a'), on('sb', 'dd', 'b'), step('post')] },
    { id: 'p2', title: 'P2', when: { step: 'dd', options: ['a'] }, steps: [on('later', 'dd', 'a', 'b')] },
  ],
});
const ids = (d: Draft, pi = 0) => d.phases[pi]!.steps.map((s) => s.id);
const whens = (d: Draft) => Object.fromEntries(d.phases.flatMap((p) => [[`phase:${p.id}`, p.when ?? null], ...p.steps.map((s) => [s.id, s.when ?? null])]));

// Invariant: no condition is left naming a step that is not a decision, or an option the decision does not have.
describe('decision and condition operations', () => {
  it('removing a decision drops every condition on it, phase conditions included', () => {
    const w = whens(removeStep(branchy(), 0, 1));
    expect([w.sa, w.sb, w.later, w['phase:p2']]).toEqual([null, null, null, null]);
  });

  it('removing the phase holding a decision drops the conditions on it', () => {
    const d = { ...branchy(), phases: [{ id: 'p0', title: 'P0', steps: [step('zero')] }, ...branchy().phases] };
    expect(whens(removePhase(d, 1))).toEqual({ 'phase:p0': null, zero: null, 'phase:p2': null, later: null });
  });

  it('changing a decision to another type strips its options and the conditions on it', () => {
    const d = setStepType(branchy(), 0, 1, 'freeform');
    expect(d.phases[0]!.steps[1]).not.toHaveProperty('decision');
    expect(whens(d).sa).toBeNull();
  });

  it('removing an option drops it from every condition, and the condition once none is left; a decision keeps two options', () => {
    let d = addOption(branchy(), 0, 1);
    expect(d.phases[0]!.steps[1]!.decision!.options.map((o) => o.id)).toEqual(['a', 'b', 'option-3']);
    d = removeOption(d, 0, 1, 1);
    expect([whens(d).sb, whens(d).later]).toEqual([null, { step: 'dd', options: ['a'] }]);
    expect(removeOption(branchy(), 0, 1, 0)).toEqual(branchy());
  });

  it('renaming an option id rewrites the conditions naming it; a blank or duplicate id is ignored', () => {
    const d = setOption(branchy(), 0, 1, 0, { id: 'alpha', label: 'Alpha' });
    expect(d.phases[0]!.steps[1]!.decision!.options[0]).toEqual({ id: 'alpha', label: 'Alpha' });
    expect([whens(d).sa, whens(d).later, whens(d)['phase:p2']]).toEqual([{ step: 'dd', options: ['alpha'] }, { step: 'dd', options: ['alpha', 'b'] }, { step: 'dd', options: ['alpha'] }]);
    for (const id of ['', 'b']) expect(setOption(branchy(), 0, 1, 0, { id }).phases[0]!.steps[1]!.decision!.options[0]!.id).toBe('a');
  });

  it('moveOption reorders options without touching conditions', () => {
    const d = moveOption(branchy(), 0, 1, 0, 1);
    expect(d.phases[0]!.steps[1]!.decision!.options.map((o) => o.id)).toEqual(['b', 'a']);
    expect(whens(d)).toEqual(whens(branchy()));
  });

  it('renaming a decision step rewrites every condition on it', () => {
    const w = whens(renameStepId(branchy(), 0, 1, 'choice'));
    expect([w.sa, w.later, w['phase:p2']].map((x) => x?.step)).toEqual(['choice', 'choice', 'choice']);
  });

  it('conditions: set, toggle options (never the last one), clear', () => {
    let d = setStepCondition(branchy(), 0, 4, { step: 'dd', options: ['b'] });
    d = toggleStepConditionOption(d, 0, 4, 'a');
    expect(d.phases[0]!.steps[4]!.when).toEqual({ step: 'dd', options: ['b', 'a'] });
    d = toggleStepConditionOption(toggleStepConditionOption(d, 0, 4, 'b'), 0, 4, 'a');
    expect(d.phases[0]!.steps[4]!.when).toEqual({ step: 'dd', options: ['a'] });
    expect(setStepCondition(d, 0, 4, null).phases[0]!.steps[4]).not.toHaveProperty('when');
    let p = togglePhaseConditionOption(branchy(), 1, 'b');
    expect(p.phases[1]!.when).toEqual({ step: 'dd', options: ['a', 'b'] });
    p = togglePhaseConditionOption(togglePhaseConditionOption(p, 1, 'a'), 1, 'b');
    expect(p.phases[1]!.when).toEqual({ step: 'dd', options: ['b'] });
    expect(setPhaseCondition(p, 1, null).phases[1]).not.toHaveProperty('when');
  });

  it('decisionsBefore lists earlier phases’ decisions, and with a step index the earlier ones of its own phase', () => {
    const d = branchy();
    expect(decisionsBefore(d, 0, 1).map((s) => s.id)).toEqual([]);
    expect(decisionsBefore(d, 0, 2).map((s) => s.id)).toEqual(['dd']);
    expect(decisionsBefore(d, 0).map((s) => s.id)).toEqual([]);
    expect(decisionsBefore(d, 1).map((s) => s.id)).toEqual(['dd']);
  });

  it('addStepToBranch adds a conditioned step after the decision’s branch, or at the end of the phase for an earlier phase’s decision', () => {
    let d = addStepToBranch(branchy(), 0, 'dd', 'b');
    expect(ids(d)).toEqual(['pre', 'dd', 'sa', 'sb', 'step-6', 'post']);
    expect(d.phases[0]!.steps[4]!.when).toEqual({ step: 'dd', options: ['b'] });
    d = addStepToBranch(d, 1, 'dd', 'a');
    expect(d.phases[1]!.steps.map((s) => [s.id, s.when])).toEqual([['later', { step: 'dd', options: ['a', 'b'] }], ['step-2', { step: 'dd', options: ['a'] }]]);
  });

  it('a nested decision’s steps count as its parent’s branch', () => {
    const d: Draft = { name: '', description: '', params: [], phases: [{ id: 'p', title: 'P', steps: [dec('d1'), dec('d2', ['x', 'y'], ['d1', 'a']), on('sx', 'd2', 'x'), step('post')] }] };
    expect(ids(addStepToBranch(d, 0, 'd1', 'b'))).toEqual(['d1', 'd2', 'sx', 'step-5', 'post']);
  });

  it('moveStep moves a decision with its branch, swaps steps within a branch, and never lifts a step above its decision', () => {
    const d = branchy();
    expect(ids(moveStep(d, 0, 1, -1))).toEqual(['dd', 'sa', 'sb', 'pre', 'post']);
    expect(ids(moveStep(d, 0, 1, 1))).toEqual(['pre', 'post', 'dd', 'sa', 'sb']);
    expect(ids(moveStep(d, 0, 3, -1))).toEqual(['pre', 'dd', 'sb', 'sa', 'post']);
    expect(moveStep(d, 0, 2, -1)).toBe(d);
    expect([canMoveStep(d, 0, 2, -1), canMoveStep(d, 0, 2, 1), canMoveStep(d, 0, 1, -1), canMoveStep(d, 0, 4, 1)]).toEqual([false, true, true, false]);
  });

  it('toBody sends when only where set, and a decision as {question, decider, options}', () => {
    const body = toBody(branchy());
    expect(body.phases[0]).not.toHaveProperty('when');
    expect(body.phases[1]!.when).toEqual({ step: 'dd', options: ['a'] });
    expect(body.phases[0]!.steps[0]).not.toHaveProperty('when');
    expect(body.phases[0]!.steps[1]!.decision).toEqual({ question: 'q', decider: 'human', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
    expect(toBody(setStepType(branchy(), 0, 1, 'freeform')).phases[0]!.steps[1]).not.toHaveProperty('decision');
  });
});
