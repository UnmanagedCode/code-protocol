import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { runBrief } from '../src/views.js';
import { CONDUCTOR, OTHER_CONDUCTOR, WORKER_A, actor, cleanup, makeEngine, phase, protocolBody, refused, startRunOf, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);

async function nested(h) {
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner-a'), step('inner-b')])], 'Child protocol'));
  const r = await startRunOf(h, [phase('one', [step('s', 'subprotocol', { protocolId: child.id })])], { project: 'demo', worktree: 'feat' });
  return { ...r, childProtocolId: child.id };
}

test("starting a subprotocol step creates a child run from the parent's snapshot with the parent link, target and conductor", async () => {
  const h = await makeEngine();
  const { runId, childProtocolId } = await nested(h);
  // Edit the child protocol after the parent run started: the child run must use the snapshot.
  const cur = h.engine.getProtocol(childProtocolId);
  await h.engine.updateProtocol(childProtocolId, { revision: cur.revision, name: 'Edited', phases: [phase('x', [step('changed')])] });
  await h.engine.startStep(runId, 's', W);
  const st = stepOf(h, runId, 's');
  assert.equal(st.status, 'in-progress');
  const child = h.engine.getRun(st.childRunId);
  assert.deepEqual(child.parent, { runId, stepId: 's' });
  assert.equal(child.protocolId, childProtocolId);
  assert.equal(child.protocolName, 'Child protocol');
  assert.deepEqual(child.definition.phases[0].steps.map((s) => s.id), ['inner-a', 'inner-b']);
  assert.deepEqual([child.project, child.worktree], ['demo', 'feat']);
  assert.equal(runBrief(h.engine, child).conductorSessionId, CONDUCTOR.sessionId);
  assert.equal(st.trail.at(-1).event, 'child-run-started');
  await refused(h.engine.submitProof(runId, 's', { proof: 'done?' }, C), 'DERIVED_STEP');
});

test("the child run's completion derives the parent step done", async () => {
  const h = await makeEngine();
  const { runId } = await nested(h);
  await h.engine.startStep(runId, 's', W);
  const childRunId = stepOf(h, runId, 's').childRunId;
  await h.engine.submitProof(childRunId, 'inner-a', { proof: 'a', accept: true }, C);
  assert.equal(stepOf(h, runId, 's').status, 'in-progress');
  await h.engine.submitProof(childRunId, 'inner-b', { proof: 'b', accept: true }, C);
  const st = stepOf(h, runId, 's');
  assert.equal(st.status, 'done');
  assert.deepEqual(st.signoff.acceptedBy, { kind: 'plugin', sessionId: null });
  assert.match(st.signoff.proof, new RegExp(childRunId));
  assert.equal(h.engine.getRun(runId).status, 'done');
});

test('the assigned conductor of the root run acts in the child run; claiming either run assigns the whole tree', async () => {
  const h = await makeEngine();
  const { runId } = await nested(h);
  await h.engine.startStep(runId, 's', W);
  const childRunId = stepOf(h, runId, 's').childRunId;
  const C2 = actor(OTHER_CONDUCTOR);
  await refused(h.engine.claimRun(childRunId, {}, C2), 'ASSIGNED_ELSEWHERE');
  await h.engine.claimRun(childRunId, { force: true }, C2);
  assert.equal(h.engine.getRun(runId).conductorSessionId, OTHER_CONDUCTOR.sessionId);
  assert.equal(runBrief(h.engine, h.engine.getRun(childRunId)).conductorSessionId, OTHER_CONDUCTOR.sessionId);
  await refused(h.engine.submitProof(childRunId, 'inner-a', { proof: 'a', accept: true }, C), 'NOT_ASSIGNED_CONDUCTOR');
  await h.engine.submitProof(childRunId, 'inner-a', { proof: 'a', accept: true }, C2);
  await h.engine.claimRun(runId, { force: true }, C);
  assert.equal(runBrief(h.engine, h.engine.getRun(childRunId)).conductorSessionId, CONDUCTOR.sessionId);
});

test('claim_run is conductor-only (NOT_CONDUCTOR)', async () => {
  const h = await makeEngine();
  const { runId } = await nested(h);
  await refused(h.engine.claimRun(runId, {}, W), 'NOT_CONDUCTOR');
  await refused(h.engine.startRun({ protocolId: h.engine.getRun(runId).protocolId }, W), 'NOT_CONDUCTOR');
});

test('a child run gets the resolved mapping (literal and parent placeholder), its command sees them as env, and its title is substituted', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol({
    name: 'Child', params: [{ id: 'who', label: 'Who', pattern: '[a-z]+' }, { id: 'n', label: 'N', pattern: '[0-9]+' }],
    phases: [phase('x', [step('c', 'command', { command: { shell: 'true' } })])],
  });
  const parent = await h.engine.createProtocol({
    name: 'Parent', params: [{ id: 'owner', label: 'Owner', pattern: '[a-z]+' }],
    phases: [phase('one', [step('s', 'subprotocol', { title: 'Hand to {{owner}}', protocolId: child.id, params: { who: '{{owner}}', n: '3' } })])],
  });
  const runId = await h.engine.startRun({ protocolId: parent.id, project: 'demo', params: { owner: 'ann' } }, C);
  await h.engine.startStep(runId, 's', W);
  const childRun = h.engine.getRun(stepOf(h, runId, 's').childRunId);
  assert.deepEqual(childRun.params, { who: 'ann', n: '3' });
  assert.equal(childRun.title, `${h.engine.getRun(runId).title} › Hand to ann`);
  await h.engine.runCheck(childRun.id, 'c', W);
  assert.deepEqual(h.cc.execs()[0].body.env, { CP_PARAM_WHO: 'ann', CP_PARAM_N: '3' });
});
