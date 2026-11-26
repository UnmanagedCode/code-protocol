import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CONDUCTOR, WORKER_A, actor, cleanup, makeEngine, phase, protocolBody, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);

// A fake exec that serves `files` (path → content) for `sed -n A,Bp ./p` and `test -f ./p`.
function fileExec(files) {
  return ({ argv }) => {
    const rel = argv.at(-1).replace(/^\.\//, '');
    if (!(rel in files)) return { status: 200, json: { exitCode: argv[0] === 'test' ? 1 : 2, stdout: '', stderr: 'no such file', durationMs: 1 } };
    if (argv[0] === 'test') return { status: 200, json: { exitCode: 0, stdout: '', stderr: '', durationMs: 1 } };
    const [a, b] = argv[2].replace(/p$/, '').split(',').map(Number);
    const lines = files[rel].split('\n').slice(a - 1, b);
    return { status: 200, json: { exitCode: 0, stdout: lines.length ? `${lines.join('\n')}\n` : '', stderr: '', durationMs: 1 } };
  };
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

test('a line-range artifact stores the referenced lines on submit via sed -n A,Bp ./path, with no commit pinning', async () => {
  const h = await makeEngine();
  h.cc.setExec(fileExec({ 'src/app.js': 'l1\nl2\nl3\nl4\nl5' }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])], { project: 'demo', worktree: 'feat' });
  await h.engine.submitProof(runId, 'a', { proof: 'see lines', artifacts: [{ path: 'src/app.js', lines: '2-4' }, { path: 'src/app.js' }] }, W);
  const [ranged, whole] = stepOf(h, runId, 'a').submission.artifacts;
  assert.deepEqual(h.cc.execs()[0].body.argv, ['sed', '-n', '2,4p', './src/app.js']);
  assert.deepEqual(h.cc.execs()[1].body.argv, ['test', '-f', './src/app.js']);
  assert.equal(h.cc.execs()[0].body.project, 'demo');
  assert.equal(h.cc.execs()[0].body.worktree, 'feat');
  assert.equal(ranged.snapshot.text, 'l2\nl3\nl4\n');
  assert.deepEqual(ranged.lines, { start: 2, end: 4 });
  assert.equal(whole.snapshot, null);
  const json = JSON.stringify(h.engine.getRun(runId));
  assert.doesNotMatch(json, /"(commit|sha)"/i);
  // The snapshot survives the file changing later.
  h.cc.setExec(fileExec({ 'src/app.js': 'rewritten' }));
  await h.engine.reviewProof(runId, 'a', { verdict: 'accept' }, C);
  assert.equal(stepOf(h, runId, 'a').signoff.artifacts[0].snapshot.text, 'l2\nl3\nl4\n');
});

test('a missing file or an empty line range is ARTIFACT_UNREADABLE and records nothing', async () => {
  const h = await makeEngine();
  h.cc.setExec(fileExec({ 'a.txt': 'one\ntwo' }));
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  const e = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'missing.txt' }] }, W), 'ARTIFACT_UNREADABLE');
  assert.equal(e.details.path, 'missing.txt');
  await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'a.txt', lines: '50-60' }] }, W), 'ARTIFACT_UNREADABLE');
  h.cc.setExec(() => ({ status: 404, json: { error: 'unknown project', code: 'PROJECT_UNKNOWN' } }));
  const e2 = await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'a.txt' }] }, W), 'ARTIFACT_UNREADABLE');
  assert.equal(e2.details.code, 'PROJECT_UNKNOWN');
  assert.equal(stepOf(h, runId, 'a').status, 'open');
});

test('absolute paths, .. segments and malformed artifacts are ARTIFACT_INVALID before any read', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('a')])]);
  for (const bad of [{ path: '/etc/passwd' }, { path: 'src/../../secret' }, { path: 'a', lines: '0-3' }, { path: 'a', lines: '5-2' }, { path: 'a', lines: '1-501' }, { path: 'a', content: 'b' }, { nope: 1 }, 'str']) {
    await refused(h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [bad] }, W), 'ARTIFACT_INVALID');
  }
  assert.equal(h.cc.execs().length, 0);
});

test("a file artifact's target falls back to the run's project and worktree; its own project drops the run worktree; no target is TARGET_MISSING", async () => {
  const h = await makeEngine();
  h.cc.setExec(fileExec({ 'f.txt': 'x' }));
  const { runId } = await startRunOf(h, [phase('one', [step('a'), step('b')])], { project: 'demo', worktree: 'feat' });
  await h.engine.submitProof(runId, 'a', { proof: 'x', artifacts: [{ path: 'f.txt' }, { path: 'f.txt', project: 'other' }, { path: 'f.txt', worktree: 'w2' }] }, W);
  const targets = h.cc.execs().map((r) => [r.body.project, r.body.worktree ?? null]);
  assert.deepEqual(targets, [['demo', 'feat'], ['other', null], ['demo', 'w2']]);

  const h2 = await makeEngine();
  const { runId: r2 } = await startRunOf(h2, [phase('one', [step('a')])], { project: null });
  await refused(h2.engine.submitProof(r2, 'a', { proof: 'x', artifacts: [{ path: 'f.txt' }] }, W), 'TARGET_MISSING');
});
