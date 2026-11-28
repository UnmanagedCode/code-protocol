import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLUG_RE } from '../src/ids.js';
import { DECISION_OPTIONS_MAX } from '../src/limits.js';
import { DECIDERS, STEP_TYPES, validateProtocol } from '../src/validate.js';
import {
  addItem, addOption, addParam, addPhase, addStep, addStepToBranch, fromProtocol, moveStep, moveStepToPhase, newDraft, removeOption, removeStep, renameStepId,
  setItem, setOption, setParam, setPhaseCondition, setStep, setStepType, toBody, toggleDependency, toggleStepConditionOption,
} from '../frontend/src/lib/draft.ts';
import { slugify } from '../frontend/src/lib/slug.ts';
import { DECIDER_LABELS, STEP_TYPE_INFO } from '../frontend/src/lib/stepTypes.ts';
import { COL_SPAN, COL_START, GRID_COLS, MAX_COLUMNS } from '../frontend/src/components/branch/layoutClasses.ts';

// The UI's own copies of backend facts (step types, which types take artifactsRequired, the id
// pattern) must agree with the backend's single sources, and anything the draft operations
// build must pass validateProtocol.

const OTHER = 'p-0123456789';
const validate = (body) => validateProtocol(body, { protocols: new Map([[OTHER, { params: [], phases: [] }]]), selfId: null });

// A one-step protocol of `type`, built with the minimum the type's field needs to be valid.
function oneStep(type, artifactsRequired) {
  let d = newDraft();
  d = { ...d, name: 'P' };
  d = setStepType(d, 0, 0, type);
  d = setStep(d, 0, 0, { artifactsRequired });
  const s = d.phases[0].steps[0];
  if (type === 'command') d = setStep(d, 0, 0, { command: { ...s.command, shell: 'true' } });
  if (type === 'subprotocol') d = setStep(d, 0, 0, { protocolId: OTHER });
  if (type === 'decision') d = setStep(d, 0, 0, { decision: { ...s.decision, question: 'Which way?' } });
  return d;
}

test('STEP_TYPE_INFO has exactly the backend’s step types', () => {
  assert.deepEqual(Object.keys(STEP_TYPE_INFO).sort(), [...STEP_TYPES].sort());
});

test('allowsArtifactsRequired matches what validateProtocol accepts for each type', () => {
  for (const type of STEP_TYPES) {
    const accepted = (() => { try { validate(toBody(oneStep(type, true))); return true; } catch (e) { assert.equal(e.code, 'DEFINITION_INVALID'); return false; } })();
    assert.equal(STEP_TYPE_INFO[type].allowsArtifactsRequired, accepted, type);
  }
});

test('slugify output always matches SLUG_RE', () => {
  const titles = ['', 'Hello, World!', 'ÀÉÎõü', '日本語のタイトル', 'x'.repeat(200), '---', '  a  b  ', '0', '🎉🎉', 'A_b.c/d'];
  const taken = new Set();
  for (const t of titles) for (let i = 0; i < 3; i++) { const id = slugify(t, taken); assert.match(id, SLUG_RE, JSON.stringify(t)); taken.add(id); }
});

test('a draft built with draft.ts operations across all six types validates after toBody', () => {
  let d = newDraft();
  d = { ...d, name: 'All types' };
  // Phase 1 holds one step of each type, with dependencies and renames in the mix.
  const types = ['freeform', 'checklist', 'human', 'command', 'quorum', 'subprotocol'];
  for (let i = 1; i < types.length; i++) d = addStep(d, 0);
  types.forEach((t, i) => { d = setStepType(d, 0, i, t); });
  d = setStep(d, 0, 3, { command: { shell: 'true', project: '', worktree: null, timeoutMs: 5000 } });
  d = setStep(d, 0, 4, { quorum: { required: 2, of: 3 } });
  d = setStep(d, 0, 5, { protocolId: OTHER });
  d = addItem(d, 0, 1);
  d = setItem(d, 0, 1, 0, { text: 'first thing' });
  d = toggleDependency(d, 0, 1, d.phases[0].steps[0].id);
  d = toggleDependency(d, 0, 2, d.phases[0].steps[1].id);
  d = renameStepId(d, 0, 0, 'kickoff');
  d = addPhase(d);
  d = addStep(d, 1);
  d = toggleDependency(d, 1, 1, d.phases[1].steps[0].id);
  d = removeStep(d, 0, 2);
  assert.doesNotThrow(() => validate(toBody(d)));
  const v = validate(toBody(d));
  assert.equal(v.phases[0].steps.find((s) => s.id === 'kickoff').type, 'freeform');
});

test('fromProtocol(stored record) → toBody round-trips the stored form and still validates', () => {
  const stored = validate({
    name: 'Stored',
    description: 'd',
    phases: [{ id: 'a', title: 'A', steps: [
      { id: 's1', title: 'S1', type: 'command', command: { shell: 'make' } },
      { id: 's2', title: 'S2', type: 'checklist', items: [{ id: 'i', text: 't' }], dependsOn: ['s1'] },
      { id: 's3', title: 'S3', type: 'quorum', quorum: { required: 1, of: 2 }, artifactsRequired: true },
    ] }],
  });
  const body = toBody(fromProtocol(stored));
  assert.deepEqual(body, { name: stored.name, description: stored.description, params: stored.params, phases: stored.phases });
  assert.deepEqual(validate(body), stored);
});

test('after moveStepToPhase the body still validates', () => {
  let d = newDraft();
  d = { ...d, name: 'Moves' };
  d = addStep(d, 0);
  d = addStep(d, 0);
  const [a, b] = d.phases[0].steps.map((s) => s.id);
  d = toggleDependency(d, 0, 1, a);
  d = toggleDependency(d, 0, 2, b);
  d = addPhase(d);
  d = moveStepToPhase(d, 0, 1, 1);
  assert.doesNotThrow(() => validate(toBody(d)));
});

test('the UI offers exactly the backend’s deciders', () => {
  assert.deepEqual(Object.keys(DECIDER_LABELS).sort(), [...DECIDERS].sort());
});

test('the branch grid class tables cover 1..DECISION_OPTIONS_MAX columns', () => {
  assert.equal(MAX_COLUMNS, DECISION_OPTIONS_MAX);
  for (const table of [GRID_COLS, COL_START, COL_SPAN]) {
    for (let n = 1; n <= DECISION_OPTIONS_MAX; n++) assert.match(table[n], new RegExp(`-${n}$`));
  }
});

test('drafts built and edited with the decision and condition operations validate after toBody', () => {
  let d = { ...newDraft(), name: 'Branches' };
  d = addStep(d, 0);
  d = setStepType(d, 0, 1, 'decision');
  d = setStep(d, 0, 1, { decision: { ...d.phases[0].steps[1].decision, question: 'Which way?' } });
  const dec = d.phases[0].steps[1].id;
  d = addStepToBranch(d, 0, dec, 'option-a');
  d = addStepToBranch(d, 0, dec, 'option-b');
  d = addOption(d, 0, 1);
  d = addStepToBranch(d, 0, dec, 'option-3');
  d = toggleStepConditionOption(d, 0, 4, 'option-a');
  d = setOption(d, 0, 1, 0, { id: 'yes', label: 'Yes' });
  d = moveStep(d, 0, 1, -1);
  d = renameStepId(d, 0, 0, 'choice');
  d = addPhase(d);
  d = setPhaseCondition(d, 1, { step: 'choice', options: ['yes', 'option-b'] });
  d = addStepToBranch(d, 1, 'choice', 'option-3');
  const ok = (draft, what) => assert.doesNotThrow(() => validate(toBody(draft)), what);
  ok(d, 'built');
  const v = validate(toBody(d));
  assert.deepEqual(v.phases[1].when, { step: 'choice', options: ['yes', 'option-b'] });
  ok(removeOption(d, 0, 0, 0), 'an option removed');
  ok(removeStep(d, 0, 0), 'the decision removed');
  ok(setStepType(d, 0, 0, 'freeform'), 'the decision retyped');
});

test('a draft with params, placeholders and a sub-protocol mapping passes validateProtocol, and the stored form round-trips through fromProtocol and toBody', () => {
  const child = { params: [{ id: 'n', label: 'N', pattern: '[0-9]+' }], phases: [] };
  const protocols = new Map([[OTHER, child]]);
  let d = { ...newDraft(), name: 'P' };
  d = addParam(d);
  d = setParam(d, 0, { id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' });
  d = setStep(d, 0, 0, { title: 'Fix {{ticket}}' });
  d = addStep(d, 0);
  d = setStepType(d, 0, 1, 'subprotocol');
  d = setStep(d, 0, 1, { protocolId: OTHER });
  d = setStep(d, 0, 1, { params: { n: '7' } });
  const stored = validateProtocol(toBody(d), { protocols, selfId: null });
  assert.deepEqual(stored.params, [{ id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' }]);
  assert.deepEqual(stored.phases[0].steps[1].params, { n: '7' });
  assert.deepEqual(validateProtocol(toBody(fromProtocol(stored)), { protocols, selfId: null }), stored);
});
