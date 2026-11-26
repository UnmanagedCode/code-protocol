import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runView } from '../src/views.js';
import { TRAIL_PREVIEW_CHARS } from '../src/limits.js';
import { CONDUCTOR, HUMAN, WORKER_A, actor, cleanup, makeEngine, phase, protocolBody, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);
const signOff = (h, runId, stepId) => h.engine.submitProof(runId, stepId, { proof: `did ${stepId}`, accept: true }, C);
// A proof longer than a trail summary's preview, so only a full copy can equal it.
const longProof = (id) => `proof of ${id} ${'x'.repeat(TRAIL_PREVIEW_CHARS)} end ${id}`;
const statuses = (h, runId) => Object.fromEntries(Object.entries(h.engine.peekRun(runId).steps).map(([k, v]) => [k, v.status]));

test('reopening a done step reopens done steps that transitively depend on it and no others', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [
    step('a'), step('b', 'freeform', { dependsOn: ['a'] }), step('c', 'freeform', { dependsOn: ['b'] }), step('d'),
  ])]);
  for (const s of ['a', 'b', 'c', 'd']) await h.engine.submitProof(runId, s, { proof: longProof(s), accept: true }, C);
  await h.engine.reopen(runId, 'a', { reason: 'regression found' }, C);
  assert.deepEqual(statuses(h, runId), { a: 'in-progress', b: 'in-progress', c: 'in-progress', d: 'done' });
  for (const s of ['a', 'b', 'c']) {
    const cleared = stepOf(h, runId, s).lastCleared;
    assert.equal(cleared?.event, 'reopened', `${s} keeps its cleared sign-off`);
    assert.equal(cleared.submission.proof, longProof(s), `${s} keeps its full old proof`);
  }
  assert.equal(stepOf(h, runId, 'd').lastCleared, null, 'an untouched step has nothing cleared');
  const cTrail = stepOf(h, runId, 'c').trail.at(-1);
  assert.equal(cTrail.event, 'reopened');
  assert.equal(cTrail.cascadeFrom, 'a');
  assert.equal(stepOf(h, runId, 'a').trail.at(-1).reason, 'regression found');
  assert.equal(stepOf(h, runId, 'a').signoff, null);
});

test('reopening a step in a complete phase re-locks later phases: done steps stay done, open steps cannot start, pending proof cannot be accepted; the run returns to active', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')]), phase('two', [step('b'), step('c'), step('d')])]);
  await signOff(h, runId, 'a');
  await signOff(h, runId, 'b');
  await h.engine.startStep(runId, 'c', W);
  await h.engine.submitProof(runId, 'c', { proof: 'c work' }, W);
  await h.engine.reopen(runId, 'a', { reason: 'redo' }, C);
  const v = runView(h.engine, h.engine.getRun(runId));
  assert.deepEqual(v.phases.map((p) => p.status), ['active', 'locked']);
  assert.equal(stepOf(h, runId, 'b').status, 'done', 'kept work stays done');
  await refused(h.engine.startStep(runId, 'd', W), 'PHASE_LOCKED');
  await refused(h.engine.reviewProof(runId, 'c', { verdict: 'accept' }, C), 'PHASE_LOCKED');
  assert.equal(stepOf(h, runId, 'c').status, 'proof-submitted', 'pending proof is kept');
  assert.equal(v.status, 'active');
});

test('a run that was done returns to active with completedAt cleared when a step reopens', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await signOff(h, runId, 'a');
  assert.equal(h.engine.getRun(runId).status, 'done');
  await h.engine.reopen(runId, 'a', { reason: 'not really' }, C);
  assert.equal(h.engine.getRun(runId).status, 'active');
  assert.equal(h.engine.getRun(runId).completedAt, null);
});

test('redoing the reopened step restores the gate and later phases complete without redoing kept work', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')]), phase('two', [step('b'), step('c')])]);
  await signOff(h, runId, 'a');
  await signOff(h, runId, 'b');
  await h.engine.startStep(runId, 'c', W);
  await h.engine.submitProof(runId, 'c', { proof: 'c work' }, W);
  await h.engine.reopen(runId, 'a', { reason: 'redo' }, C);
  await h.engine.submitProof(runId, 'a', { proof: 'redone', accept: true }, C);
  await h.engine.reviewProof(runId, 'c', { verdict: 'accept' }, C);
  assert.deepEqual(statuses(h, runId), { a: 'done', b: 'done', c: 'done' });
  assert.equal(h.engine.getRun(runId).status, 'done');
});

test('reopen of a non-done step is INVALID_TRANSITION', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  const e = await refused(h.engine.reopen(runId, 'a', { reason: 'x' }, C), 'INVALID_TRANSITION');
  assert.equal(e.details.status, 'open');
});

test('a worker cannot reopen (NOT_ASSIGNED_CONDUCTOR); a human can', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await signOff(h, runId, 'a');
  await refused(h.engine.reopen(runId, 'a', { reason: 'x' }, W), 'NOT_ASSIGNED_CONDUCTOR');
  await h.engine.reopen(runId, 'a', { reason: 'human says no' }, HUMAN);
  assert.equal(stepOf(h, runId, 'a').status, 'in-progress');
});

test('reopening a subprotocol step directly is DERIVED_STEP', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const { runId } = await startRunOf(h, [phase('one', [step('s', 'subprotocol', { protocolId: child.id })])]);
  await h.engine.startStep(runId, 's', C);
  const childRunId = stepOf(h, runId, 's').childRunId;
  await signOff(h, childRunId, 'inner');
  assert.equal(stepOf(h, runId, 's').status, 'done');
  await refused(h.engine.reopen(runId, 's', { reason: 'x' }, C), 'DERIVED_STEP');
});

test("reopening inside a done child run reopens the parent's subprotocol step and its dependents", async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const { runId } = await startRunOf(h, [phase('one', [step('s', 'subprotocol', { protocolId: child.id }), step('after', 'freeform', { dependsOn: ['s'] })])]);
  await h.engine.startStep(runId, 's', C);
  const childRunId = stepOf(h, runId, 's').childRunId;
  await signOff(h, childRunId, 'inner');
  await signOff(h, runId, 'after');
  assert.equal(h.engine.getRun(runId).status, 'done');
  await h.engine.reopen(childRunId, 'inner', { reason: 'child regression' }, C);
  assert.equal(h.engine.getRun(childRunId).status, 'active');
  assert.deepEqual(statuses(h, runId), { s: 'in-progress', after: 'in-progress' });
  assert.equal(h.engine.getRun(runId).status, 'active');
  // Redoing the child step re-derives the parent step done.
  await signOff(h, childRunId, 'inner');
  assert.equal(stepOf(h, runId, 's').status, 'done');
});

test('reopening a checklist item reopens the done step and clears a pending final', async () => {
  const h = await makeEngine();
  const items = [{ id: 'x', text: 'X' }, { id: 'y', text: 'Y' }];
  const { runId } = await startRunOf(h, [phase('one', [step('c', 'checklist', { items })])]);
  for (const itemId of ['x', 'y']) await h.engine.submitProof(runId, 'c', { itemId, proof: `did ${itemId}`, accept: true }, C);
  await h.engine.submitProof(runId, 'c', { proof: longProof('final'), artifacts: [{ content: 'final evidence' }] }, W);
  await h.engine.reopen(runId, 'c', { itemId: 'x', reason: 'x broke' }, C);
  let st = stepOf(h, runId, 'c');
  assert.equal(st.status, 'in-progress');
  assert.equal(st.submission, null, 'the pending final summary is cleared');
  assert.equal(st.lastCleared?.event, 'rejected', 'the cleared final summary is kept');
  assert.equal(st.lastCleared.submission.proof, longProof('final'));
  assert.equal(st.lastCleared.submission.artifacts[0].text, 'final evidence');
  assert.deepEqual(st.lastCleared.submission.submittedBy, { kind: 'worker', sessionId: WORKER_A.sessionId });
  assert.equal(st.items.x.status, 'open');
  assert.equal(st.items.y.status, 'accepted');
  // Now complete it and reopen an item of a done step.
  await h.engine.submitProof(runId, 'c', { itemId: 'x', proof: 'fixed x', accept: true }, C);
  await h.engine.submitProof(runId, 'c', { proof: 'summary 2', accept: true }, C);
  assert.equal(stepOf(h, runId, 'c').status, 'done');
  await h.engine.reopen(runId, 'c', { itemId: 'y', reason: 'y broke' }, C);
  st = stepOf(h, runId, 'c');
  assert.equal(st.status, 'in-progress');
  assert.equal(st.items.y.status, 'open');
  assert.equal(st.items.x.status, 'accepted');
});

test('reopening a checklist item that is not accepted is INVALID_TRANSITION with the item id in details', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('c', 'checklist', { items: [{ id: 'x', text: 'X' }] })])]);
  const e = await refused(h.engine.reopen(runId, 'c', { itemId: 'x', reason: 'r' }, C), 'INVALID_TRANSITION');
  assert.deepEqual(e.details, { status: 'open', itemId: 'x' });
});
