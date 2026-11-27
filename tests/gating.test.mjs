import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runView } from '../src/views.js';
import { CONDUCTOR, WORKER_A, actor, cleanup, makeEngine, phase, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);
const signOff = (h, runId, stepId) => h.engine.submitProof(runId, stepId, { proof: `did ${stepId}`, accept: true }, C);

test('phase lock: a phase-2 step cannot start (PHASE_LOCKED) until every phase-1 step is done', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')]), phase('two', [step('c')])]);
  await refused(h.engine.startStep(runId, 'c', W), 'PHASE_LOCKED');
  await refused(h.engine.submitProof(runId, 'c', { proof: 'early' }, W), 'PHASE_LOCKED');
  await signOff(h, runId, 'a');
  await refused(h.engine.startStep(runId, 'c', W), 'PHASE_LOCKED');
  await signOff(h, runId, 'b');
  await h.engine.startStep(runId, 'c', W);
  assert.equal(stepOf(h, runId, 'c').status, 'in-progress');
});

test("a locked open step's view status is locked and its phase reads locked", async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')]), phase('two', [step('c')])]);
  const v = runView(h.engine, h.engine.getRun(runId));
  assert.deepEqual(v.phases.map((p) => p.status), ['active', 'locked']);
  assert.equal(v.phases[1].steps[0].status, 'locked');
  assert.equal(v.phases[1].steps[0].locked, true);
  assert.equal(v.phases[0].steps[0].status, 'open');
});

test('intra-phase dependency: a dependent step can start and submit early, but acceptance is refused DEPS_INCOMPLETE until its dependency is done', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b', 'freeform', { dependsOn: ['a'] })])]);
  await h.engine.startStep(runId, 'b', W);
  await h.engine.submitProof(runId, 'b', { proof: 'b early' }, W);
  const e = await refused(h.engine.reviewProof(runId, 'b', { verdict: 'accept' }, C), 'DEPS_INCOMPLETE');
  assert.deepEqual(e.details.pending, ['a']);
  await signOff(h, runId, 'a');
  await h.engine.reviewProof(runId, 'b', { verdict: 'accept' }, C);
  assert.equal(stepOf(h, runId, 'b').status, 'done');
});

test('a conductor sign-off of a dependent step is refused DEPS_INCOMPLETE and leaves no submission', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b', 'freeform', { dependsOn: ['a'] })])]);
  await refused(signOff(h, runId, 'b'), 'DEPS_INCOMPLETE');
  assert.equal(stepOf(h, runId, 'b').status, 'open');
  assert.equal(stepOf(h, runId, 'b').submission, null);
});

test('phase done = all its steps done; run done = all phases done, with completedAt set', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')]), phase('two', [step('c')])]);
  await signOff(h, runId, 'a');
  let v = runView(h.engine, h.engine.getRun(runId));
  assert.equal(v.phases[0].status, 'active');
  await signOff(h, runId, 'b');
  v = runView(h.engine, h.engine.getRun(runId));
  assert.deepEqual(v.phases.map((p) => p.status), ['complete', 'active']);
  assert.equal(v.status, 'active');
  assert.equal(v.completedAt, null);
  await signOff(h, runId, 'c');
  v = runView(h.engine, h.engine.getRun(runId));
  assert.deepEqual(v.phases.map((p) => p.status), ['complete', 'complete']);
  assert.equal(v.status, 'done');
  assert.equal(typeof v.completedAt, 'string');
  assert.deepEqual(v.progress, { steps: 3, stepsDone: 3, stepsSkipped: 0, phases: 2, phasesComplete: 2, phasesSkipped: 0 });
});
