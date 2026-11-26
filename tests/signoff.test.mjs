import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { ANON, CONDUCTOR, OTHER_CONDUCTOR, WORKER_A, WORKER_B, actor, cleanup, makeEngine, phase, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const C2 = actor(OTHER_CONDUCTOR);
const W = actor(WORKER_A);
const WB = actor(WORKER_B);

test("a worker can submit proof but never accept it — neither its own nor another's (NOT_ASSIGNED_CONDUCTOR)", async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'mine' }, W);
  assert.equal(stepOf(h, runId, 'a').status, 'proof-submitted');
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, W), 'NOT_ASSIGNED_CONDUCTOR');
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, WB), 'NOT_ASSIGNED_CONDUCTOR');
  assert.equal(stepOf(h, runId, 'a').status, 'proof-submitted');
});

test("a worker's accept:true is refused NOT_ASSIGNED_CONDUCTOR and records nothing", async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await refused(h.engine.submitProof(runId, 'a', { proof: 'self-accept', accept: true }, W), 'NOT_ASSIGNED_CONDUCTOR');
  assert.equal(stepOf(h, runId, 'a').status, 'open');
  assert.deepEqual(stepOf(h, runId, 'a').trail, []);
});

test('an unassigned conductor cannot accept proof', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'p' }, W);
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C2), 'NOT_ASSIGNED_CONDUCTOR');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'p', accept: true }, C2), 'INVALID_TRANSITION');
});

test("the assigned conductor accepts a worker's proof", async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'worker proof' }, W);
  await h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C);
  const st = stepOf(h, runId, 'a');
  assert.equal(st.status, 'done');
  assert.equal(st.signoff.proof, 'worker proof');
  assert.deepEqual(st.signoff.submittedBy, { kind: 'worker', sessionId: WORKER_A.sessionId });
  assert.deepEqual(st.signoff.acceptedBy, { kind: 'conductor', sessionId: CONDUCTOR.sessionId });
});

test('the assigned conductor signs off proof it supplied itself in one act (accept:true)', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'conductor proof', accept: true }, C);
  const st = stepOf(h, runId, 'a');
  assert.equal(st.status, 'done');
  assert.deepEqual(st.signoff.submittedBy, st.signoff.acceptedBy);
  assert.deepEqual(st.trail.map((e) => e.event), ['started', 'submitted', 'signed-off']);
});

test('rejection returns the step to in-progress with the reason and the rejected proof in the trail', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'weak' }, W);
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'reject' }, C), 'INVALID_ARGUMENT');
  await h.engine.reviewProof(runId, 'a', { verdict: 'reject', reason: 'no tests' }, C);
  const st = stepOf(h, runId, 'a');
  assert.equal(st.status, 'in-progress');
  assert.equal(st.submission, null);
  const last = st.trail.at(-1);
  assert.equal(last.event, 'rejected');
  assert.equal(last.reason, 'no tests');
  assert.equal(last.submission.proofPreview, 'weak');
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C), 'NO_PENDING_PROOF');
});

test('anonymous callers cannot mutate (CALLER_ANONYMOUS) but can read', async () => {
  const h = await makeEngine();
  const { runId, protocolId } = await startRunOf(h, [phase('one', [step('a')])]);
  const A = actor(ANON);
  await refused(h.engine.startRun({ protocolId }, A), 'CALLER_ANONYMOUS');
  await refused(h.engine.claimRun(runId, {}, A), 'CALLER_ANONYMOUS');
  await refused(h.engine.startStep(runId, 'a', A), 'CALLER_ANONYMOUS');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'x' }, A), 'CALLER_ANONYMOUS');
  await refused(h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, A), 'CALLER_ANONYMOUS');
  await refused(h.engine.attest(runId, 'a', { verdict: 'approve' }, A), 'CALLER_ANONYMOUS');
  await refused(h.engine.runCheck(runId, 'a', A), 'CALLER_ANONYMOUS');
  await refused(h.engine.reopen(runId, 'a', { reason: 'x' }, A), 'CALLER_ANONYMOUS');
  assert.equal(h.engine.getRun(runId).id, runId);
});

test('artifactsRequired refuses a proof without artifacts (ARTIFACTS_REQUIRED)', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a', 'freeform', { artifactsRequired: true })])]);
  await refused(h.engine.submitProof(runId, 'a', { proof: 'trust me' }, W), 'ARTIFACTS_REQUIRED');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'trust me', artifacts: [] }, W), 'ARTIFACTS_REQUIRED');
  await h.engine.submitProof(runId, 'a', { proof: 'see log', artifacts: [{ content: 'build ok', label: 'log' }] }, W);
  assert.equal(stepOf(h, runId, 'a').status, 'proof-submitted');
});

test('every sign-off records its full proof and artifacts in signoff and a summary of them in the trail', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  const artifacts = [{ content: 'evidence text', label: 'notes' }];
  await h.engine.submitProof(runId, 'a', { proof: 'it works', artifacts }, W);
  await h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C);
  const st = stepOf(h, runId, 'a');
  const expectArtifacts = [{ kind: 'content', label: 'notes', text: 'evidence text' }];
  assert.equal(st.signoff.proof, 'it works');
  assert.deepEqual(st.signoff.artifacts, expectArtifacts);
  const accepted = st.trail.find((e) => e.event === 'accepted');
  assert.equal(accepted.submission.proofPreview, 'it works');
  assert.deepEqual(accepted.submission.artifacts, [{ kind: 'content', label: 'notes', chars: 'evidence text'.length }], 'the trail carries a summary; the full text lives on signoff');
});
