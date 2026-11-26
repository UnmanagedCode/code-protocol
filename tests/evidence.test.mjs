import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createMcp } from '../src/mcp.js';
import { stepView } from '../src/views.js';
import { CONDUCTOR, WORKER_A, WORKER_B, actor, api, cleanup, freshDataDir, localExec, makeEngine, phase, protocolBody, startRunOf, startServer, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const WA = actor(WORKER_A);
const WB = actor(WORKER_B);
const BLOB = 'full artifact content '.repeat(50);
const PROOF = `full proof text ${'p'.repeat(1000)} end of proof`;

test('after an HTTP reopen the accepted proof and artifact content, line snapshots included, stay readable in full as lastCleared', async () => {
  const h = await makeEngine();
  const root = await freshDataDir();
  await fs.writeFile(path.join(root, 'f.txt'), 'line one\nline two\n');
  h.cc.setExec(localExec({ 'demo/': root }));
  const s = await startServer(h);
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: PROOF, artifacts: [{ content: BLOB, label: 'log' }, { path: 'f.txt', lines: '2' }] }, WA);
  await h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C);
  assert.equal((await api(s.url, 'POST', `/api/runs/${runId}/steps/a/reopen`, { reason: 'human reopen' })).status, 200);
  const full = await api(s.url, 'GET', `/api/runs/${runId}`);
  const cleared = full.json.run.phases[0].steps[0].lastCleared;
  assert.equal(cleared.event, 'reopened');
  assert.deepEqual(cleared.by, { kind: 'human', sessionId: null });
  assert.equal(cleared.submission.proof, PROOF);
  assert.equal(cleared.submission.artifacts[0].text, BLOB);
  assert.equal(cleared.submission.artifacts[1].snapshot.text, 'line two\n');
  assert.deepEqual(cleared.submission.acceptedBy, { kind: 'conductor', sessionId: CONDUCTOR.sessionId });
});

test('after a rejection the rejected proof stays readable in full as lastCleared', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: PROOF, artifacts: [{ content: BLOB }] }, WA);
  await h.engine.reviewProof(runId, 'a', { verdict: 'reject', reason: 'needs tests' }, C);
  const cleared = stepOf(h, runId, 'a').lastCleared;
  assert.equal(cleared.event, 'rejected');
  assert.equal(cleared.submission.proof, PROOF);
  assert.equal(cleared.submission.artifacts[0].text, BLOB);
});

test('after a quorum auto-reject the submission stays readable in full as lastCleared', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('q', 'quorum', { quorum: { required: 1, of: 1 } })])]);
  await h.engine.submitProof(runId, 'q', { proof: PROOF, artifacts: [{ content: BLOB }] }, WA);
  await h.engine.attest(runId, 'q', { verdict: 'object' }, WB);
  const cleared = stepOf(h, runId, 'q').lastCleared;
  assert.deepEqual([cleared.event, cleared.by.kind], ['quorum-failed', 'plugin']);
  assert.equal(cleared.submission.proof, PROOF);
  assert.equal(cleared.submission.artifacts[0].text, BLOB);
});

test('checklist items keep their own last cleared proof on item reject and item reopen; reopening a done checklist keeps its final sign-off', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('c', 'checklist', { items: [{ id: 'x', text: 'X' }] })])]);
  await h.engine.submitProof(runId, 'c', { itemId: 'x', proof: 'first try', artifacts: [{ content: BLOB }] }, WA);
  await h.engine.reviewProof(runId, 'c', { itemId: 'x', verdict: 'reject', reason: 'no' }, C);
  assert.equal(stepOf(h, runId, 'c').items.x.lastCleared.submission.artifacts[0].text, BLOB);
  await h.engine.submitProof(runId, 'c', { itemId: 'x', proof: 'second try', accept: true }, C);
  await h.engine.submitProof(runId, 'c', { proof: 'final summary', accept: true }, C);
  await h.engine.reopen(runId, 'c', { itemId: 'x', reason: 'x regressed' }, C);
  const st = stepOf(h, runId, 'c');
  assert.deepEqual([st.items.x.lastCleared.event, st.items.x.lastCleared.submission.proof], ['reopened', 'second try']);
  assert.deepEqual([st.lastCleared.event, st.lastCleared.submission.proof], ['reopened', 'final summary']);
  const view = stepView(h.engine.getRun(runId), 'c');
  assert.equal(view.items[0].lastCleared.submission.proof, 'second try');
});

test('each new clear replaces lastCleared, so a step holds at most one cleared copy', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  for (const proof of ['one', 'two', 'three']) {
    await h.engine.submitProof(runId, 'a', { proof, artifacts: [{ content: BLOB }] }, WA);
    await h.engine.reviewProof(runId, 'a', { verdict: 'reject', reason: 'again' }, C);
  }
  const st = stepOf(h, runId, 'a');
  assert.equal(st.lastCleared.submission.proof, 'three');
  assert.equal(JSON.stringify(st).split(BLOB).length - 1, 1, 'the artifact content is stored exactly once');
});

test('the text step detail renders the last cleared proof in full and prints a pending proof only once', async () => {
  const h = await makeEngine();
  const mcp = createMcp(h.engine);
  const text = async (runId, stepId) => (await mcp.handle({ tool: 'get_run', arguments: { runId, stepId }, caller: CONDUCTOR, format: 'text' })).body.text;
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  await h.engine.submitProof(runId, 'a', { proof: 'UNIQUE-PENDING-PROOF', artifacts: [{ content: 'UNIQUE-BLOB' }] }, WA);
  const pending = await text(runId, 'a');
  const head = pending.slice(0, pending.indexOf('\ntrail:'));
  assert.equal(head.split('UNIQUE-PENDING-PROOF').length - 1, 1, 'above the trail the pending proof is printed once, not again as a hint');
  assert.doesNotMatch(head, /pending proof by/);
  await h.engine.reviewProof(runId, 'a', { verdict: 'reject', reason: 'no' }, C);
  const after = await text(runId, 'a');
  assert.match(after, /last cleared \(rejected .* by conductor c0nd0001\):/);
  assert.match(after, /UNIQUE-PENDING-PROOF/);
  assert.match(after, /UNIQUE-BLOB/);
});
