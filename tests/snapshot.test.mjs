import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { READ_SCRIPT } from '../src/artifacts.js';
import { ARTIFACT_TEXT_TOTAL_MAX_CHARS, CONTENT_ARTIFACT_MAX_CHARS, SNAPSHOT_MAX_BYTES } from '../src/limits.js';
import { CONDUCTOR, HUMAN, WORKER_A, actor, cleanup, freshDataDir, localExec, makeEngine, phase, protocolBody, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);

// A temp project root holding `files` (relative path → content).
async function projectRoot(files) {
  const root = await freshDataDir();
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), content);
  }
  return root;
}

test("a run's definition, nested definitions included, is unchanged by later protocol edits or deletion", async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const { runId, protocolId } = await startRunOf(h, [phase('one', [step('a'), step('s', 'subprotocol', { protocolId: child.id })])]);
  const before = JSON.stringify(h.engine.getRun(runId).definitions);
  await h.engine.updateProtocol(child.id, { revision: 1, name: 'Child v2', phases: [phase('x', [step('different')])] });
  await h.engine.updateProtocol(protocolId, { revision: 1, name: 'Root v2', phases: [phase('one', [step('z')])] });
  await h.engine.deleteProtocol(protocolId);
  const run = h.engine.getRun(runId);
  assert.equal(JSON.stringify(run.definitions), before);
  assert.deepEqual(run.definition.phases[0].steps.map((s) => s.id), ['a', 's']);
  assert.equal(run.definition.revision, 1);
  await h.engine.startStep(runId, 's', W);
  assert.deepEqual(h.engine.getRun(stepOf(h, runId, 's').childRunId).definition.phases[0].steps.map((s) => s.id), ['inner']);
});

test('a line-range artifact snapshots the referenced lines on submit through the read script in the target root, with no commit pinning', async () => {
  const h = await makeEngine();
  const root = await projectRoot({ 'src/app.js': 'l1\nl2\nl3\nl4\nl5\n' });
  h.cc.setExec(localExec({ 'demo/feat': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])], { project: 'demo', worktree: 'feat' });
  await h.engine.submitProof(runId, 'a', { proof: 'see lines', artifacts: [{ path: 'src/app.js', lines: '2-4' }, { path: 'src/app.js' }] }, W);
  const [ranged, whole] = stepOf(h, runId, 'a').submission.artifacts;
  const [e1, e2] = h.cc.execs().map((r) => r.body);
  assert.deepEqual(e1.argv, ['sh', '-c', READ_SCRIPT, 'sh', 'src/app.js', '2', '4']);
  assert.deepEqual(e2.argv, ['sh', '-c', READ_SCRIPT, 'sh', 'src/app.js', '', '']);
  assert.deepEqual([e1.project, e1.worktree], ['demo', 'feat']);
  assert.equal(ranged.snapshot.text, 'l2\nl3\nl4\n');
  assert.deepEqual(ranged.lines, { start: 2, end: 4 });
  assert.equal(whole.snapshot, null);
  assert.doesNotMatch(JSON.stringify(h.engine.getRun(runId)), /"(commit|sha)"/i);
  // The snapshot survives the file changing later.
  await fs.writeFile(path.join(root, 'src/app.js'), 'rewritten\n');
  await h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C);
  assert.equal(stepOf(h, runId, 'a').signoff.artifacts[0].snapshot.text, 'l2\nl3\nl4\n');
});

test('a missing file, a directory, an empty line range or a cc refusal is ARTIFACT_UNREADABLE and records nothing', async () => {
  const h = await makeEngine();
  const root = await projectRoot({ 'a.txt': 'one\ntwo\n', 'dir/x.txt': 'x' });
  h.cc.setExec(localExec({ 'demo/': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  const e = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'missing.txt' }] }, W), 'ARTIFACT_UNREADABLE');
  assert.equal(e.details.path, 'missing.txt');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'dir' }] }, W), 'ARTIFACT_UNREADABLE');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'a.txt', lines: '50-60' }] }, W), 'ARTIFACT_UNREADABLE');
  h.cc.setExec(() => ({ status: 404, json: { error: 'unknown project', code: 'PROJECT_UNKNOWN' } }));
  const e2 = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'a.txt' }] }, W), 'ARTIFACT_UNREADABLE');
  assert.equal(e2.details.code, 'PROJECT_UNKNOWN');
  assert.equal(stepOf(h, runId, 'a').status, 'open');
});

test('a symlink resolving outside the project root is ARTIFACT_UNREADABLE; one resolving inside is read', async () => {
  const h = await makeEngine();
  const outside = await projectRoot({ 'secret.txt': 'TOP SECRET\n' });
  const root = await projectRoot({ 'real.txt': 'inside\n' });
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
  await fs.symlink(outside, path.join(root, 'leakdir'));
  await fs.symlink(path.join(root, 'real.txt'), path.join(root, 'alias.txt'));
  h.cc.setExec(localExec({ 'demo/': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  for (const artifact of [{ path: 'leak.txt', lines: '1' }, { path: 'leak.txt' }, { path: 'leakdir/secret.txt', lines: '1' }]) {
    const e = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [artifact] }, W), 'ARTIFACT_UNREADABLE');
    assert.match(e.details.reason, /outside the project\/worktree root/);
    assert.doesNotMatch(JSON.stringify(e), /TOP SECRET/);
  }
  await h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'alias.txt', lines: '1' }] }, W);
  assert.equal(stepOf(h, runId, 'a').submission.artifacts[0].snapshot.text, 'inside\n');
});

test('absolute paths, .. segments, oversized line numbers and malformed artifacts are ARTIFACT_INVALID before any read', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  for (const bad of [{ path: '/etc/passwd' }, { path: 'src/../../secret' }, { path: 'a', lines: '0-3' }, { path: 'a', lines: '5-2' }, { path: 'a', lines: '1-501' },
    { path: 'a', lines: `${'9'.repeat(400)}` }, { path: 'a', content: 'b' }, { nope: 1 }, 'str']) {
    await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [bad] }, W), 'ARTIFACT_INVALID');
  }
  assert.equal(h.cc.execs().length, 0);
});

test('content artifacts of one submission are capped in total at ARTIFACT_TEXT_TOTAL_MAX_CHARS', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')])]);
  const n = Math.floor(ARTIFACT_TEXT_TOTAL_MAX_CHARS / CONTENT_ARTIFACT_MAX_CHARS);
  const full = Array.from({ length: n }, () => ({ content: 'x'.repeat(CONTENT_ARTIFACT_MAX_CHARS) }));
  await h.engine.submitProof(runId, 'a', { proof: 'at the budget', artifacts: full }, W);
  const e = await refused(h.engine.submitProof(runId, 'b', { proof: 'over', artifacts: [...full, { content: 'x' }] }, W), 'ARTIFACT_INVALID');
  assert.equal(e.details.index, n);
});

test("a file artifact's target falls back to the run's project and worktree, its own project drops the run worktree, and no target is TARGET_MISSING", async () => {
  const h = await makeEngine();
  const root = await projectRoot({ 'f.txt': 'x\n' });
  h.cc.setExec(localExec({ 'demo/feat': root, 'other/': root, 'demo/w2': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])], { project: 'demo', worktree: 'feat' });
  await h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'f.txt' }, { path: 'f.txt', project: 'other' }, { path: 'f.txt', worktree: 'w2' }] }, C);
  const targets = h.cc.execs().map((r) => [r.body.project, r.body.worktree ?? null]);
  assert.deepEqual(targets, [['demo', 'feat'], ['other', null], ['demo', 'w2']]);

  const h2 = await makeEngine();
  const { runId: r2 } = await startRunOf(h2, [phase('one', [step('a')])], { project: null });
  await refused(h2.engine.submitProof(r2, 'a', { proof: 'x', artifacts: [{ path: 'f.txt' }] }, W), 'TARGET_MISSING');
});

test('a worker may reference files only in the run target (ARTIFACT_TARGET_FORBIDDEN otherwise); the assigned conductor and a human may name another target', async () => {
  const h = await makeEngine();
  const root = await projectRoot({ 'f.txt': 'x\n' });
  h.cc.setExec(localExec({ 'demo/feat': root, 'other/': root, 'demo/': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b'), step('ok', 'human')])], { project: 'demo', worktree: 'feat' });
  for (const artifact of [{ path: 'f.txt', project: 'other' }, { path: 'f.txt', worktree: 'w2' }, { path: 'f.txt', project: 'demo' }]) {
    await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [artifact] }, W), 'ARTIFACT_TARGET_FORBIDDEN');
  }
  assert.equal(h.cc.execs().length, 0, 'refused before any read');
  await h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'f.txt', project: 'demo', worktree: 'feat' }] }, W);
  await h.engine.submitProof(runId, 'b', { proof: 'x', artifacts: [{ path: 'f.txt', project: 'other' }] }, C);
  await h.engine.humanSignoff(runId, 'ok', { proof: 'x', artifacts: [{ path: 'f.txt', project: 'other' }] }, HUMAN);
  assert.equal(stepOf(h, runId, 'ok').status, 'done');
});

test('line snapshots count toward the per-submission artifact text budget with content artifacts', async () => {
  const h = await makeEngine();
  const line = 'y'.repeat(199);
  const root = await projectRoot({ 'big.txt': `${Array.from({ length: 500 }, () => line).join('\n')}\n` });
  h.cc.setExec(localExec({ 'demo/': root }));
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')])]);
  // A 500-line range of this file is clipped to a SNAPSHOT_MAX_BYTES snapshot.
  const over = ARTIFACT_TEXT_TOTAL_MAX_CHARS - SNAPSHOT_MAX_BYTES + 1; // content chars that leave no room for the snapshot
  const contents = [{ content: 'c'.repeat(over - 1) }, { content: 'c' }];
  const e = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [...contents, { path: 'big.txt', lines: '1-500' }] }, W), 'ARTIFACT_INVALID');
  assert.equal(e.details.index, 2, 'refused at the snapshot that crosses the budget');
  const three = Array.from({ length: Math.floor(ARTIFACT_TEXT_TOTAL_MAX_CHARS / SNAPSHOT_MAX_BYTES) + 1 }, () => ({ path: 'big.txt', lines: '1-500' }));
  await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: three }, W), 'ARTIFACT_INVALID');
  assert.equal(stepOf(h, runId, 'a').status, 'open');
  await h.engine.submitProof(runId, 'b', { proof: 'x', artifacts: [{ content: 'c'.repeat(ARTIFACT_TEXT_TOTAL_MAX_CHARS - SNAPSHOT_MAX_BYTES) }, { path: 'big.txt', lines: '1-500' }] }, W);
  assert.equal(stepOf(h, runId, 'b').submission.artifacts[1].snapshot.text.length, SNAPSHOT_MAX_BYTES);
});

test('a read killed by a signal is ARTIFACT_UNREADABLE with a named reason, never "exited null"', async () => {
  const h = await makeEngine();
  h.cc.setExec(() => ({ status: 200, json: { exitCode: null, stdout: '', stderr: '', durationMs: 1 } }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  const e = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'f.txt' }] }, W), 'ARTIFACT_UNREADABLE');
  assert.match(e.details.reason, /killed by a signal/);
  assert.doesNotMatch(e.message, /null/);
});
