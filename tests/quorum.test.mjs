import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CONDUCTOR, WORKER_A, WORKER_B, WORKER_C, actor, cleanup, makeEngine, phase, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const [WA, WB, WC] = [WORKER_A, WORKER_B, WORKER_C].map(actor);
const WD = actor({ sessionId: 'w0rker0d', project: 'demo' });

async function quorumRun(h, quorum = { required: 2, of: 3 }, extraSteps = []) {
  const r = await startRunOf(h, [phase('one', [...extraSteps, step('q', 'quorum', { quorum, ...(extraSteps.length ? { dependsOn: [extraSteps[0].id] } : {}) })])]);
  await h.engine.submitProof(r.runId, 'q', { proof: 'design doc v2' }, WA);
  return r;
}

test('attestations come from distinct workers: a repeat is ALREADY_ATTESTED', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h);
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, WB);
  await refused(h.engine.attest(runId, 'q', { verdict: 'approve' }, WB), 'ALREADY_ATTESTED');
  assert.equal(stepOf(h, runId, 'q').attestations.length, 1);
});

test('the submitter cannot attest (SUBMITTER_CANNOT_ATTEST)', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h);
  await refused(h.engine.attest(runId, 'q', { verdict: 'approve' }, WA), 'SUBMITTER_CANNOT_ATTEST');
});

test('a conductor cannot attest (NOT_WORKER)', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h);
  await refused(h.engine.attest(runId, 'q', { verdict: 'approve' }, C), 'NOT_WORKER');
});

test('N approvals complete the step', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h);
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, WB);
  assert.equal(stepOf(h, runId, 'q').status, 'proof-submitted');
  await h.engine.attest(runId, 'q', { verdict: 'approve', note: 'lgtm' }, WC);
  const st = stepOf(h, runId, 'q');
  assert.equal(st.status, 'done');
  assert.deepEqual(st.signoff.acceptedBy, { kind: 'plugin', sessionId: null });
  assert.match(st.signoff.proof, /design doc v2/);
});

test('objections beyond M − N auto-reject the submission (quorum-failed)', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h, { required: 2, of: 3 });
  await h.engine.attest(runId, 'q', { verdict: 'object', note: 'missing threat model' }, WB);
  assert.equal(stepOf(h, runId, 'q').status, 'proof-submitted', 'one objection still leaves 2 of 3 reachable');
  await h.engine.attest(runId, 'q', { verdict: 'object' }, WC);
  const st = stepOf(h, runId, 'q');
  assert.equal(st.status, 'in-progress');
  assert.equal(st.submission, null);
  assert.deepEqual(st.attestations, []);
  const failed = st.trail.find((e) => e.event === 'quorum-failed');
  assert.equal(failed.submission.proofPreview, 'design doc v2');
  assert.equal(failed.attestations.length, 2);
  await refused(h.engine.attest(runId, 'q', { verdict: 'approve' }, WD), 'NO_PENDING_PROOF');
});

test('quorum met while a dependency is open completes automatically once the dependency is done', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h, { required: 1, of: 1 }, [step('pre')]);
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, WB);
  assert.equal(stepOf(h, runId, 'q').status, 'proof-submitted', 'completion waits for the dependency');
  await h.engine.submitProof(runId, 'pre', { proof: 'pre done', accept: true }, C);
  assert.equal(stepOf(h, runId, 'q').status, 'done');
  assert.equal(h.engine.getRun(runId).status, 'done');
});

test('once M verdicts are counted further attestations are QUORUM_CLOSED, so attestations never grow past M', async () => {
  const h = await makeEngine();
  const { runId } = await quorumRun(h, { required: 1, of: 1 }, [step('pre')]);
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, WB);
  await refused(h.engine.attest(runId, 'q', { verdict: 'object' }, WC), 'QUORUM_CLOSED');
  const st = stepOf(h, runId, 'q');
  assert.equal(st.attestations.length, 1);
  assert.equal(st.trail.filter((e) => e.event === 'attested').length, 1);
  await h.engine.submitProof(runId, 'pre', { proof: 'pre done', accept: true }, C);
  assert.equal(stepOf(h, runId, 'q').status, 'done');
});

test('accept:true and review accept on a quorum step are WRONG_STEP_TYPE; the conductor may reject', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('q', 'quorum', { quorum: { required: 1, of: 2 } })])]);
  await refused(h.engine.submitProof(runId, 'q', { proof: 'x', accept: true }, C), 'WRONG_STEP_TYPE');
  await h.engine.submitProof(runId, 'q', { proof: 'x' }, WA);
  await refused(h.engine.reviewProof(runId, 'q', { verdict: 'accept' }, C), 'WRONG_STEP_TYPE');
  await h.engine.reviewProof(runId, 'q', { verdict: 'reject', reason: 'wrong doc' }, C);
  assert.equal(stepOf(h, runId, 'q').status, 'in-progress');
});
