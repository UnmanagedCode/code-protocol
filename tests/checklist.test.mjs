import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CONDUCTOR, WORKER_A, actor, cleanup, makeEngine, phase, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);
const items = [{ id: 'lint', text: 'Lint is clean' }, { id: 'docs', text: 'Docs updated' }];
const checklistRun = (h, extra = {}) => startRunOf(h, [phase('one', [step('c', 'checklist', { items, ...extra })])]);

test('each item needs its own proof and individual acceptance', async () => {
  const h = await makeEngine();
  const { runId } = await checklistRun(h);
  await h.engine.submitProof(runId, 'c', { itemId: 'lint', proof: 'eslint 0 errors' }, W);
  let st = stepOf(h, runId, 'c');
  assert.equal(st.status, 'in-progress', 'the first item submission starts the step');
  assert.equal(st.items.lint.status, 'proof-submitted');
  assert.equal(st.items.docs.status, 'open');
  await refused(h.engine.reviewProof(runId, 'c', { itemId: 'docs', verdict: 'accept' }, C), 'NO_PENDING_PROOF');
  await h.engine.reviewProof(runId, 'c', { itemId: 'lint', verdict: 'accept' }, C);
  st = stepOf(h, runId, 'c');
  assert.equal(st.items.lint.status, 'accepted');
  assert.equal(st.items.lint.submission.proof, 'eslint 0 errors');
  assert.equal(st.items.docs.status, 'open');
  assert.equal(st.status, 'in-progress');
});

test('the final sign-off is refused CHECKLIST_INCOMPLETE until every item is accepted', async () => {
  const h = await makeEngine();
  const { runId } = await checklistRun(h);
  await refused(h.engine.submitProof(runId, 'c', { proof: 'all good' }, W), 'CHECKLIST_INCOMPLETE');
  await h.engine.submitProof(runId, 'c', { itemId: 'lint', proof: 'ok', accept: true }, C);
  const e = await refused(h.engine.submitProof(runId, 'c', { proof: 'all good', accept: true }, C), 'CHECKLIST_INCOMPLETE');
  assert.deepEqual(e.details.pending, ['docs']);
  await h.engine.submitProof(runId, 'c', { itemId: 'docs', proof: 'pending' }, W);
  await refused(h.engine.submitProof(runId, 'c', { proof: 'all good' }, W), 'CHECKLIST_INCOMPLETE');
});

test('the final summary is reviewed like freeform proof and completes the step', async () => {
  const h = await makeEngine();
  const { runId } = await checklistRun(h);
  for (const i of items) await h.engine.submitProof(runId, 'c', { itemId: i.id, proof: `${i.id} ok`, accept: true }, C);
  await h.engine.submitProof(runId, 'c', { proof: 'end state: lint clean, docs current' }, W);
  assert.equal(stepOf(h, runId, 'c').status, 'proof-submitted');
  await refused(h.engine.reviewProof(runId, 'c', { verdict: 'accept' }, W), 'NOT_ASSIGNED_CONDUCTOR');
  await h.engine.reviewProof(runId, 'c', { verdict: 'accept' }, C);
  const st = stepOf(h, runId, 'c');
  assert.equal(st.status, 'done');
  assert.equal(st.signoff.proof, 'end state: lint clean, docs current');
});

test('a rejected item returns to open with the reason in the trail', async () => {
  const h = await makeEngine();
  const { runId } = await checklistRun(h);
  await h.engine.submitProof(runId, 'c', { itemId: 'docs', proof: 'kinda' }, W);
  await h.engine.reviewProof(runId, 'c', { itemId: 'docs', verdict: 'reject', reason: 'README untouched' }, C);
  const st = stepOf(h, runId, 'c');
  assert.equal(st.items.docs.status, 'open');
  assert.equal(st.items.docs.submission, null);
  const last = st.trail.at(-1);
  assert.deepEqual([last.event, last.itemId, last.reason], ['rejected', 'docs', 'README untouched']);
  await h.engine.submitProof(runId, 'c', { itemId: 'docs', proof: 'README updated' }, W);
});

test('item ids are validated (ITEM_UNKNOWN), and itemId on a non-checklist step is WRONG_STEP_TYPE', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('c', 'checklist', { items }), step('f')])]);
  await refused(h.engine.submitProof(runId, 'c', { itemId: 'ghost', proof: 'x' }, W), 'ITEM_UNKNOWN');
  await refused(h.engine.reviewProof(runId, 'c', { itemId: 'ghost', verdict: 'accept' }, C), 'ITEM_UNKNOWN');
  await refused(h.engine.submitProof(runId, 'f', { itemId: 'lint', proof: 'x' }, W), 'WRONG_STEP_TYPE');
});

test('artifactsRequired applies to every item proof and to the final summary', async () => {
  const h = await makeEngine();
  const { runId } = await checklistRun(h, { artifactsRequired: true });
  const art = [{ content: 'proof blob' }];
  await refused(h.engine.submitProof(runId, 'c', { itemId: 'lint', proof: 'x', accept: true }, C), 'ARTIFACTS_REQUIRED');
  for (const i of items) await h.engine.submitProof(runId, 'c', { itemId: i.id, proof: 'x', artifacts: art, accept: true }, C);
  await refused(h.engine.submitProof(runId, 'c', { proof: 'final', accept: true }, C), 'ARTIFACTS_REQUIRED');
  await h.engine.submitProof(runId, 'c', { proof: 'final', artifacts: art, accept: true }, C);
  assert.equal(stepOf(h, runId, 'c').status, 'done');
});
