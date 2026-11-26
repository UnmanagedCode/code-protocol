import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLUG_RE } from '../src/ids.js';
import { STEP_TYPES, validateProtocol } from '../src/validate.js';
import {
  addItem, addPhase, addStep, fromProtocol, moveStepToPhase, newDraft, removeStep, renameStepId, setItem, setStep, setStepType, toBody, toggleDependency,
} from '../frontend/src/lib/draft.ts';
import { slugify } from '../frontend/src/lib/slug.ts';
import { STEP_TYPE_INFO } from '../frontend/src/lib/stepTypes.ts';

// The UI's own copies of backend facts (step types, which types take artifactsRequired, the id
// pattern) must agree with the backend's single sources, and anything the draft operations
// build must pass validateProtocol.

const OTHER = 'p-0123456789';
const validate = (body) => validateProtocol(body, { protocols: new Map([[OTHER, { phases: [] }]]), selfId: null });

// A one-step protocol of `type`, built with the minimum the type's field needs to be valid.
function oneStep(type, artifactsRequired) {
  let d = newDraft();
  d = { ...d, name: 'P' };
  d = setStepType(d, 0, 0, type);
  d = setStep(d, 0, 0, { artifactsRequired });
  const s = d.phases[0].steps[0];
  if (type === 'command') d = setStep(d, 0, 0, { command: { ...s.command, shell: 'true' } });
  if (type === 'subprotocol') d = setStep(d, 0, 0, { protocolId: OTHER });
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
  assert.deepEqual(body, { name: stored.name, description: stored.description, phases: stored.phases });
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
