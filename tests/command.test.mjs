import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { COMMAND_DEFAULT_TIMEOUT_MS, COMMAND_MAX_OUTPUT_BYTES, OUTPUT_TAIL_BYTES } from '../src/limits.js';
import { CONDUCTOR, WORKER_A, actor, cleanup, fakeCc, freshDataDir, makeEngine, phase, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);
const cmd = (id, command, extra = {}) => step(id, 'command', { command, ...extra });
const ok = (over = {}) => () => ({ status: 200, json: { exitCode: 0, stdout: 'all tests passed\n', stderr: '', encoding: 'utf8', durationMs: 42, ...over } });

test('exit 0 completes the step and stores exit code, output tails and duration as proof', async () => {
  const h = await makeEngine();
  h.cc.setExec(ok());
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'npm test' })])]);
  await h.engine.runCheck(runId, 't', W);
  const st = stepOf(h, runId, 't');
  assert.equal(st.status, 'done');
  assert.equal(st.check.status, 'passed');
  assert.equal(st.check.exitCode, 0);
  assert.equal(st.check.stdoutTail, 'all tests passed\n');
  assert.equal(st.check.durationMs, 42);
  assert.equal(st.signoff.check.exitCode, 0);
  assert.match(st.signoff.proof, /exited 0 in 42 ms/);
  assert.deepEqual(st.trail.map((e) => e.event), ['started', 'check-started', 'check-finished', 'done']);
  assert.equal(h.cc.prompts().length, 0, 'the waiting caller got the result: no message');
});

test('a non-zero exit leaves the step in-progress with the failed attempt in the trail', async () => {
  const h = await makeEngine();
  h.cc.setExec(ok({ exitCode: 2, stderr: 'boom\n' }));
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'npm test' })])]);
  await h.engine.runCheck(runId, 't', W);
  const st = stepOf(h, runId, 't');
  assert.equal(st.status, 'in-progress');
  assert.equal(st.check.status, 'failed');
  assert.equal(st.check.exitCode, 2);
  const finished = st.trail.find((e) => e.event === 'check-finished');
  assert.equal(finished.check.stderrTail, 'boom\n');
  h.cc.setExec(ok());
  await h.engine.runCheck(runId, 't', W);
  assert.equal(stepOf(h, runId, 't').status, 'done', 'a later passing attempt completes it');
});

test('EXEC_TIMEOUT and EXEC_OUTPUT_TOO_LARGE are recorded as failed with their code', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'slow' })])]);
  h.cc.setExec(() => ({ status: 504, json: { error: 'did not finish', code: 'EXEC_TIMEOUT', stdout: 'partial', stderr: '', durationMs: 1000 } }));
  await h.engine.runCheck(runId, 't', W);
  let check = stepOf(h, runId, 't').check;
  assert.deepEqual([check.status, check.code, check.stdoutTail], ['failed', 'EXEC_TIMEOUT', 'partial']);
  h.cc.setExec(() => ({ status: 422, json: { error: 'output exceeded', code: 'EXEC_OUTPUT_TOO_LARGE', limitBytes: 1 } }));
  await h.engine.runCheck(runId, 't', W);
  check = stepOf(h, runId, 't').check;
  assert.deepEqual([check.status, check.code, check.stdoutTail, check.stderrTail], ['failed', 'EXEC_OUTPUT_TOO_LARGE', '', '']);
  assert.equal(stepOf(h, runId, 't').status, 'in-progress');
});

test('the exec request carries the snapshotted shell, resolved project/worktree, timeout and COMMAND_MAX_OUTPUT_BYTES', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'npm test -- --grep x', timeoutMs: 5000 }), cmd('d', { shell: 'true' })])], { project: 'demo', worktree: 'feat' });
  await h.engine.runCheck(runId, 't', W);
  await h.engine.runCheck(runId, 'd', W);
  const [a, b] = h.cc.execs().map((r) => r.body);
  assert.deepEqual(a, { project: 'demo', worktree: 'feat', shell: 'npm test -- --grep x', timeoutMs: 5000, maxOutputBytes: COMMAND_MAX_OUTPUT_BYTES });
  assert.equal(b.timeoutMs, COMMAND_DEFAULT_TIMEOUT_MS);
});

test("a step's own target overrides the run target, and a missing target is TARGET_MISSING before any exec", async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [cmd('own', { shell: 'true', project: 'other' }), cmd('wt', { shell: 'true', worktree: 'w2' })])], { project: 'demo', worktree: 'feat' });
  await h.engine.runCheck(runId, 'own', W);
  await h.engine.runCheck(runId, 'wt', W);
  const [a, b] = h.cc.execs().map((r) => r.body);
  assert.equal(a.project, 'other');
  assert.equal('worktree' in a, false, 'a step naming its own project does not inherit the run worktree');
  assert.deepEqual([b.project, b.worktree], ['demo', 'w2']);

  const h2 = await makeEngine();
  const { runId: r2 } = await startRunOf(h2, [phase('one', [cmd('t', { shell: 'true' })])], { project: null });
  await refused(h2.engine.runCheck(r2, 't', W), 'TARGET_MISSING');
  assert.equal(h2.cc.execs().length, 0);
  assert.equal(stepOf(h2, r2, 't').status, 'open');
});

test('run_check is refused while locked, with dependencies open, while a check is running, and on a non-command step', async () => {
  const h = await makeEngine({ checkWaitMs: 10 });
  const { runId } = await startRunOf(h, [
    phase('one', [step('a'), cmd('dep', { shell: 'true' }, { dependsOn: ['a'] }), cmd('slow', { shell: 'sleep' })]),
    phase('two', [cmd('late', { shell: 'true' })]),
  ]);
  await refused(h.engine.runCheck(runId, 'late', W), 'PHASE_LOCKED');
  await refused(h.engine.runCheck(runId, 'dep', W), 'DEPS_INCOMPLETE');
  await refused(h.engine.runCheck(runId, 'a', W), 'WRONG_STEP_TYPE');
  let release;
  h.cc.setExec(() => new Promise((r) => { release = () => r(ok()()); }));
  await h.engine.runCheck(runId, 'slow', W);
  assert.equal(stepOf(h, runId, 'slow').check.status, 'running');
  await refused(h.engine.runCheck(runId, 'slow', W), 'CHECK_RUNNING');
  release();
  await h.engine.idle();
  assert.equal(stepOf(h, runId, 'slow').status, 'done');
  await refused(h.engine.runCheck(runId, 'slow', W), 'INVALID_TRANSITION');
  assert.equal(h.cc.execs().length, 1);
});

test('output beyond OUTPUT_TAIL_BYTES is tailed, flagged truncated, and its full byte count kept', async () => {
  const h = await makeEngine();
  const big = `${'x'.repeat(OUTPUT_TAIL_BYTES)}THE-END`;
  h.cc.setExec(ok({ stdout: big }));
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'noisy' })])]);
  await h.engine.runCheck(runId, 't', W);
  const check = stepOf(h, runId, 't').check;
  assert.equal(Buffer.byteLength(check.stdoutTail), OUTPUT_TAIL_BYTES);
  assert.ok(check.stdoutTail.endsWith('THE-END'));
  assert.equal(check.truncated.stdout, true);
  assert.equal(check.stdoutBytes, big.length);
  assert.equal(check.truncated.stderr, false);
});

test('a check still running at load becomes failed with code INTERRUPTED', async () => {
  const dataDir = await freshDataDir();
  const cc = await fakeCc();
  cc.setExec(() => new Promise(() => {})); // never answers
  const h1 = await makeEngine({ dataDir, cc, checkWaitMs: 5 });
  const { runId } = await startRunOf(h1, [phase('one', [cmd('t', { shell: 'hang' })])]);
  await h1.engine.runCheck(runId, 't', W);
  assert.equal(stepOf(h1, runId, 't').check.status, 'running');
  // A second engine on the same data dir models the restarted plugin.
  const h2 = await makeEngine({ dataDir, cc: await fakeCc() });
  const st = stepOf(h2, runId, 't');
  assert.equal(st.check.status, 'failed');
  assert.equal(st.check.code, 'INTERRUPTED');
  assert.equal(st.trail.at(-1).event, 'check-finished');
  await h2.engine.runCheck(runId, 't', W);
  assert.equal(stepOf(h2, runId, 't').status, 'done', 'a fresh check can run after recovery');
  await cc.close(); // releases h1's hung exec fetch
});

test('a check outliving the wait window returns running and its result is messaged to the assigned conductor', async () => {
  const h = await makeEngine({ checkWaitMs: 10 });
  let release;
  h.cc.setExec(() => new Promise((r) => { release = () => r(ok({ exitCode: 1 })()); }));
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'long' }, { title: 'Integration suite' })])]);
  await h.engine.runCheck(runId, 't', W);
  assert.equal(stepOf(h, runId, 't').check.status, 'running');
  assert.equal(h.cc.prompts().length, 0);
  release();
  await h.engine.idle();
  await h.notifier.idle();
  const prompts = h.cc.prompts();
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].body.sessionId, CONDUCTOR.sessionId);
  assert.match(prompts[0].body.text, /Command check "Integration suite"/);
  assert.match(prompts[0].body.text, new RegExp(`\\(${runId}\\) failed \\(exit 1\\)`));
});

test('an HTTP-started check (no waiter) messages the conductor with its result', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'true' })])]);
  await h.engine.runCheck(runId, 't', C, { wait: 0 });
  await h.engine.idle();
  await h.notifier.idle();
  assert.equal(stepOf(h, runId, 't').status, 'done');
  assert.match(h.cc.prompts()[0].body.text, /passed \(exit 0\)/);
});

test('an unreachable cc records a failed check with CONDUCTOR_UNAVAILABLE', async () => {
  const cc = await fakeCc();
  const h = await makeEngine({ cc });
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'true' })])]);
  await cc.close();
  await h.engine.runCheck(runId, 't', W);
  const check = stepOf(h, runId, 't').check;
  assert.deepEqual([check.status, check.code], ['failed', 'CONDUCTOR_UNAVAILABLE']);
});

test('an exec 200 without an integer exit code is failed EXEC_NO_EXIT_CODE, and the conductor message names that code', async () => {
  const h = await makeEngine();
  h.cc.setExec(ok({ exitCode: null }));
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'killed' })])]);
  await h.engine.runCheck(runId, 't', C, { wait: 0 });
  await h.engine.idle();
  await h.notifier.idle();
  const check = stepOf(h, runId, 't').check;
  assert.deepEqual([check.status, check.exitCode, check.code], ['failed', null, 'EXEC_NO_EXIT_CODE']);
  const text = h.cc.prompts()[0].body.text;
  assert.match(text, /failed \(EXEC_NO_EXIT_CODE\)/);
  assert.doesNotMatch(text, /null/);
});

test('only the latest check keeps output tails: earlier check results in the trail keep exit code, code, timing and byte counts', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [cmd('t', { shell: 'npm test' })])]);
  h.cc.setExec(ok({ exitCode: 1, stdout: 'first out', stderr: 'first err' }));
  await h.engine.runCheck(runId, 't', W);
  h.cc.setExec(ok({ stdout: 'second out' }));
  await h.engine.runCheck(runId, 't', W);
  await h.engine.reopen(runId, 't', { reason: 'flaky' }, C);
  h.cc.setExec(ok({ stdout: 'third out' }));
  await h.engine.runCheck(runId, 't', W);
  const st = stepOf(h, runId, 't');
  const finished = st.trail.filter((e) => e.event === 'check-finished').map((e) => e.check);
  assert.equal(finished.length, 3);
  for (const c of finished.slice(0, 2)) {
    assert.deepEqual([c.stdoutTail, c.stderrTail], [null, null]);
    assert.equal(typeof c.stdoutBytes, 'number');
    assert.ok('exitCode' in c && 'durationMs' in c && 'code' in c);
  }
  assert.equal(finished[0].exitCode, 1);
  assert.equal(finished[0].stdoutBytes, 'first out'.length);
  assert.equal(finished[2].stdoutTail, 'third out');
  assert.equal(st.check.stdoutTail, 'third out');
  const json = JSON.stringify(st);
  assert.doesNotMatch(json, /first out|first err|second out/);
});

test('after a restart only the latest check keeps output: recovery drops the tails of earlier checks', async () => {
  const dataDir = await freshDataDir();
  const cc = await fakeCc();
  const h1 = await makeEngine({ dataDir, cc, checkWaitMs: 5 });
  const { runId } = await startRunOf(h1, [phase('one', [cmd('t', { shell: 'npm test' })])]);
  cc.setExec(ok({ exitCode: 1, stdout: 'earlier output' }));
  await h1.engine.runCheck(runId, 't', W);
  cc.setExec(() => new Promise(() => {}));
  await h1.engine.runCheck(runId, 't', W);
  const h2 = await makeEngine({ dataDir, cc: await fakeCc() });
  const st = stepOf(h2, runId, 't');
  const finished = st.trail.filter((e) => e.event === 'check-finished').map((e) => e.check);
  assert.deepEqual(finished.map((c) => c.code), [null, 'INTERRUPTED']);
  assert.deepEqual([finished[0].stdoutTail, finished[0].stderrTail], [null, null]);
  assert.equal(finished[0].exitCode, 1);
  assert.doesNotMatch(JSON.stringify(st), /earlier output/);
  await cc.close();
});

test('a run with params sends them as exec env (CP_PARAM_<ID>); a run without params sends no env key', async () => {
  const h = await makeEngine();
  const withP = await h.engine.createProtocol({ name: 'P', params: [{ id: 'ticket-id', label: 'T', pattern: '.+' }], phases: [phase('one', [cmd('c', { shell: 'echo "$CP_PARAM_TICKET_ID"' })])] });
  const runId = await h.engine.startRun({ protocolId: withP.id, project: 'demo', params: { 'ticket-id': 'AB-1' } }, C);
  await h.engine.runCheck(runId, 'c', W);
  assert.deepEqual(h.cc.execs()[0].body.env, { CP_PARAM_TICKET_ID: 'AB-1' });
  const { runId: plain } = await startRunOf(h, [phase('one', [cmd('c', { shell: 'true' })])]);
  await h.engine.runCheck(plain, 'c', W);
  assert.equal('env' in h.cc.execs()[1].body, false);
});
