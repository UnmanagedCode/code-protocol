import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMcp } from '../src/mcp.js';
import { runView } from '../src/views.js';
import {
  CONDUCTOR, HUMAN, WORKER_A, WORKER_B, actor, api, cleanup, makeEngine, phase, protocolBody, refused, startRunOf, startServer, step, stepOf,
} from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);

// ---- builders ----
const decision = (id, { decider = 'worker', options = ['a', 'b'], ...extra } = {}) => step(id, 'decision', {
  decision: { question: `Which way for ${id}?`, decider, options: options.map((o) => ({ id: o, label: `Option ${o.toUpperCase()}` })) },
  ...extra,
});
const when = (stepId, ...options) => ({ when: { step: stepId, options } });
const view = (h, runId) => runView(h.engine, h.engine.getRun(runId));
const sv = (h, runId, id) => view(h, runId).phases.flatMap((p) => p.steps).find((s) => s.id === id);
const statuses = (h, runId, ids) => Object.fromEntries(ids.map((id) => [id, sv(h, runId, id).status]));
const signOff = (h, runId, id) => h.engine.submitProof(runId, id, { proof: `did ${id}`, accept: true }, C);
// A worker proposes `option`; the assigned conductor accepts it.
async function decide(h, runId, id, option) {
  await h.engine.submitProof(runId, id, { option, proof: `because ${option}` }, W);
  await h.engine.reviewProof(runId, id, { verdict: 'accept' }, C);
}
const startAnother = (h, protocolId) => h.engine.startRun({ protocolId, project: 'demo' }, C);

test('worker decider: choosing an option skips the other branch, which never blocks the run (and the reverse on a second run)', async () => {
  const h = await makeEngine();
  const { runId, protocolId } = await startRunOf(h, [phase('one', [decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))])]);
  await decide(h, runId, 'd', 'a');
  assert.deepEqual(statuses(h, runId, ['d', 'sa', 'sb']), { d: 'done', sa: 'open', sb: 'skipped' });
  const sb = sv(h, runId, 'sb');
  assert.deepEqual(sb.condition, { state: 'skipped', decisionId: 'd', decisionTitle: 'Step d', option: 'a', optionLabel: 'Option A' });
  assert.equal(sv(h, runId, 'd').decision.chosen, 'a');
  await signOff(h, runId, 'sa');
  const v = view(h, runId);
  assert.equal(v.phases[0].status, 'complete');
  assert.equal(v.status, 'done');
  assert.deepEqual([stepOf(h, runId, 'sb').status, stepOf(h, runId, 'sb').trail], ['open', []], 'the skipped step was never touched');

  const run2 = await startAnother(h, protocolId);
  await decide(h, run2, 'd', 'b');
  assert.deepEqual(statuses(h, run2, ['sa', 'sb']), { sa: 'skipped', sb: 'open' });
  await signOff(h, run2, 'sb');
  assert.equal(h.engine.getRun(run2).status, 'done');
});

test('human decider: MCP proof tools refuse HUMAN_ONLY; the page sign-off records the option and messages the conductor', async () => {
  const h = await makeEngine();
  const s = await startServer(h);
  const mcp = createMcp(h.engine);
  const { runId } = await startRunOf(h, [phase('one', [decision('d', { decider: 'human' }), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))])]);
  for (const caller of [WORKER_A, CONDUCTOR]) {
    const r = await mcp.handle({ tool: 'submit_proof', arguments: { runId, stepId: 'd', option: 'a', proof: 'x', accept: caller === CONDUCTOR }, caller, format: 'json' });
    assert.equal(r.body.code, 'HUMAN_ONLY');
  }
  const res = await api(s.url, 'POST', `/api/runs/${runId}/steps/d/signoff`, { option: 'a', proof: 'A is cheaper' });
  assert.equal(res.status, 200);
  assert.deepEqual([res.json.step.status, res.json.step.decision.chosen, res.json.step.signoff.option], ['done', 'a', 'a']);
  const [msg] = h.store.outbox();
  assert.match(msg.text, /A human decided "Step d" in run ".*" \(r-[0-9a-f]+\): "Option A"\. Read it with code-protocol__get_run\./);
  assert.deepEqual(statuses(h, runId, ['sa', 'sb']), { sa: 'open', sb: 'skipped' });
  await signOff(h, runId, 'sa');
  assert.equal(h.engine.getRun(runId).status, 'done');
});

test('a step whose decision is not made reads pending, cannot start, and holds its dependents; once skipped it counts as done', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [
    decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b')), step('x', 'freeform', { dependsOn: ['sb'] }),
  ])]);
  assert.deepEqual(statuses(h, runId, ['sa', 'sb', 'x']), { sa: 'pending', sb: 'pending', x: 'open' });
  assert.deepEqual(sv(h, runId, 'sa').condition, { state: 'pending', decisionId: 'd', decisionTitle: 'Step d', option: null, optionLabel: null });
  const e = await refused(h.engine.startStep(runId, 'sa', W), 'CONDITION_PENDING');
  assert.deepEqual(e.details, { decisionId: 'd' });
  await refused(h.engine.submitProof(runId, 'sb', { proof: 'early' }, W), 'CONDITION_PENDING');
  await h.engine.submitProof(runId, 'x', { proof: 'x early' }, W);
  const deps = await refused(h.engine.reviewProof(runId, 'x', { verdict: 'accept' }, C), 'DEPS_INCOMPLETE');
  assert.deepEqual(deps.details.pending, ['sb']);
  await decide(h, runId, 'd', 'a');
  await h.engine.reviewProof(runId, 'x', { verdict: 'accept' }, C);
  assert.equal(stepOf(h, runId, 'x').status, 'done');
});

test('every way into a skipped step is refused STEP_SKIPPED, reopen included', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [
    decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b')),
    step('cmd', 'command', { command: { shell: 'true' }, ...when('d', 'b') }), step('hum', 'human', when('d', 'b')),
  ])]);
  await decide(h, runId, 'd', 'a');
  const e = await refused(h.engine.startStep(runId, 'sb', W), 'STEP_SKIPPED');
  assert.deepEqual(e.details, { decisionId: 'd', option: 'a' });
  await refused(h.engine.submitProof(runId, 'sb', { proof: 'p' }, W), 'STEP_SKIPPED');
  await refused(h.engine.runCheck(runId, 'cmd', W), 'STEP_SKIPPED');
  await refused(h.engine.humanSignoff(runId, 'hum', { proof: 'p' }, HUMAN), 'STEP_SKIPPED');
  await refused(h.engine.reopen(runId, 'sb', { reason: 'r' }, C), 'STEP_SKIPPED');
  assert.equal(h.cc.execs().length, 0, 'no command ran');
});

test('a done decision is final: MCP and HTTP reopen refuse DECISION_FINAL and leave the run file untouched', async () => {
  const h = await makeEngine();
  const s = await startServer(h);
  const mcp = createMcp(h.engine);
  const { runId } = await startRunOf(h, [phase('one', [decision('d'), step('sa', 'freeform', when('d', 'a'))])]);
  await decide(h, runId, 'd', 'a');
  const file = path.join(h.dataDir, 'runs', `${runId}.json`);
  const before = readFileSync(file);
  const r = await mcp.handle({ tool: 'reopen_step', arguments: { runId, stepId: 'd', reason: 'change of mind' }, caller: CONDUCTOR, format: 'json' });
  assert.equal(r.body.code, 'DECISION_FINAL');
  const res = await api(s.url, 'POST', `/api/runs/${runId}/steps/d/reopen`, { reason: 'change of mind' });
  assert.deepEqual([res.status, res.json.code], [409, 'DECISION_FINAL']);
  assert.ok(readFileSync(file).equals(before), 'the refusals left no trace');
});

test('a reopen cascade stops at a decision: its branch and its dependents stay done', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [
    step('a0'), decision('dd', { dependsOn: ['a0'] }), step('sa', 'freeform', when('dd', 'a')), step('sb', 'freeform', when('dd', 'b')),
    step('sa2', 'freeform', { ...when('dd', 'a'), dependsOn: ['a0'] }), step('y', 'freeform', { dependsOn: ['dd'] }),
  ])]);
  await signOff(h, runId, 'a0');
  await decide(h, runId, 'dd', 'a');
  for (const id of ['sa', 'sa2', 'y']) await signOff(h, runId, id);
  assert.equal(h.engine.getRun(runId).status, 'done');
  await h.engine.reopen(runId, 'a0', { reason: 'redo a0' }, C);
  assert.deepEqual(statuses(h, runId, ['a0', 'dd', 'sa', 'sb', 'sa2', 'y']), { a0: 'in-progress', dd: 'done', sa: 'done', sb: 'skipped', sa2: 'in-progress', y: 'done' });
  await h.engine.reopen(runId, 'sa', { reason: 'redo sa' }, C);
  assert.equal(stepOf(h, runId, 'sa').status, 'in-progress', 'a chosen-branch step reopens normally');
});

test('a rejected worker decision keeps its option in lastCleared and may be resubmitted with another option', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))])]);
  await h.engine.submitProof(runId, 'd', { option: 'a', proof: 'a looks right' }, W);
  assert.equal(sv(h, runId, 'd').submission.option, 'a');
  await h.engine.reviewProof(runId, 'd', { verdict: 'reject', reason: 'not a' }, C);
  const d = stepOf(h, runId, 'd');
  assert.deepEqual([d.status, d.lastCleared.submission.option], ['in-progress', 'a']);
  assert.equal(d.trail.find((e) => e.event === 'rejected').submission.option, 'a', 'the trail summary keeps the option');
  assert.deepEqual(statuses(h, runId, ['sa', 'sb']), { sa: 'pending', sb: 'pending' });
  await decide(h, runId, 'd', 'b');
  assert.equal(sv(h, runId, 'd').decision.chosen, 'b');
  assert.deepEqual(statuses(h, runId, ['sa', 'sb']), { sa: 'skipped', sb: 'open' });
  assert.equal(sv(h, runId, 'sb').condition.state, 'active');
});

test('the option argument: required on a decision, refused on other types, checked against the options; accept:true completes in one act', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [decision('d'), step('f')])]);
  await refused(h.engine.submitProof(runId, 'd', { proof: 'p' }, W), 'INVALID_ARGUMENT');
  await refused(h.engine.submitProof(runId, 'd', { proof: 'p', option: 7 }, W), 'INVALID_ARGUMENT');
  const e = await refused(h.engine.submitProof(runId, 'd', { proof: 'p', option: 'zzz' }, W), 'OPTION_UNKNOWN');
  assert.deepEqual(e.details.options, ['a', 'b']);
  await refused(h.engine.submitProof(runId, 'f', { proof: 'p', option: 'a' }, W), 'WRONG_STEP_TYPE');
  await h.engine.submitProof(runId, 'd', { proof: 'decided', option: 'b', accept: true }, C);
  assert.deepEqual([stepOf(h, runId, 'd').status, stepOf(h, runId, 'd').signoff.option], ['done', 'b']);
});

test('a phase condition: the other option skips the whole phase; the chosen one locks it until the earlier phase is done', async () => {
  const h = await makeEngine();
  const { runId, protocolId } = await startRunOf(h, [
    phase('one', [decision('d'), step('other')]),
    { ...phase('two', [step('x'), step('y')]), ...when('d', 'b') },
  ]);
  await decide(h, runId, 'd', 'a');
  let v = view(h, runId);
  assert.equal(v.phases[1].status, 'skipped');
  assert.deepEqual(v.phases[1].condition, { state: 'skipped', decisionId: 'd', decisionTitle: 'Step d', option: 'a', optionLabel: 'Option A' });
  assert.deepEqual(statuses(h, runId, ['x', 'y']), { x: 'skipped', y: 'skipped' });
  await signOff(h, runId, 'other');
  assert.equal(h.engine.getRun(runId).status, 'done', 'the run completes after phase one');

  const run2 = await startAnother(h, protocolId);
  await decide(h, run2, 'd', 'b');
  v = view(h, run2);
  assert.equal(v.phases[1].status, 'locked');
  assert.equal(v.phases[1].condition.state, 'active');
  assert.equal(sv(h, run2, 'x').status, 'locked');
  await refused(h.engine.startStep(run2, 'x', W), 'PHASE_LOCKED');
  await signOff(h, run2, 'other');
  assert.equal(view(h, run2).phases[1].status, 'active');
  assert.equal(sv(h, run2, 'x').status, 'open');
});

test('nested decisions: a skipped decision skips everything conditioned on it, naming the root cause', async () => {
  const h = await makeEngine();
  const { runId, protocolId } = await startRunOf(h, [phase('one', [
    decision('d1'), decision('d2', { options: ['x', 'y'], ...when('d1', 'a') }), step('s', 'freeform', when('d2', 'x')),
  ])]);
  await decide(h, runId, 'd1', 'b');
  assert.deepEqual(statuses(h, runId, ['d2', 's']), { d2: 'skipped', s: 'skipped' });
  assert.deepEqual([sv(h, runId, 's').condition.decisionId, sv(h, runId, 's').condition.option], ['d1', 'b']);
  assert.equal(h.engine.getRun(runId).status, 'done');

  const run2 = await startAnother(h, protocolId);
  await decide(h, run2, 'd1', 'a');
  assert.deepEqual(statuses(h, run2, ['d2', 's']), { d2: 'open', s: 'pending' });
  await decide(h, run2, 'd2', 'y');
  assert.deepEqual([sv(h, run2, 's').status, sv(h, run2, 's').condition.decisionId, sv(h, run2, 's').condition.option], ['skipped', 'd2', 'y']);
});

test('cross-phase conditions: a later phase branches on an earlier decision, and its skipped steps do not hold the next phase', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [
    phase('one', [decision('d'), step('other')]),
    phase('two', [step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))]),
    phase('three', [step('z')]),
  ]);
  await decide(h, runId, 'd', 'a');
  assert.deepEqual(statuses(h, runId, ['sa', 'sb']), { sa: 'locked', sb: 'skipped' });
  await signOff(h, runId, 'other');
  assert.deepEqual(view(h, runId).phases.map((p) => p.status), ['complete', 'active', 'locked']);
  await refused(h.engine.startStep(runId, 'sb', W), 'STEP_SKIPPED');
  await signOff(h, runId, 'sa');
  assert.deepEqual(view(h, runId).phases.map((p) => p.status), ['complete', 'complete', 'active']);
  await signOff(h, runId, 'z');
  assert.equal(h.engine.getRun(runId).status, 'done');
});

test('sub-protocol and quorum steps on branches: skipped ones never start a child run or take attestations; active ones work as usual', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const { runId, protocolId } = await startRunOf(h, [phase('one', [
    decision('d'), step('sub', 'subprotocol', { protocolId: child.id, ...when('d', 'a') }), step('q', 'quorum', { quorum: { required: 1, of: 1 }, ...when('d', 'b') }),
  ])]);
  await decide(h, runId, 'd', 'b');
  await refused(h.engine.startStep(runId, 'sub', W), 'STEP_SKIPPED');
  assert.equal(h.engine.listRuns('all').length, 1, 'no child run was created');
  await h.engine.submitProof(runId, 'q', { proof: 'q' }, W);
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, actor(WORKER_B));
  assert.deepEqual([stepOf(h, runId, 'q').status, h.engine.getRun(runId).status], ['done', 'done']);

  const run2 = await startAnother(h, protocolId);
  await decide(h, run2, 'd', 'a');
  await refused(h.engine.attest(run2, 'q', { verdict: 'approve' }, actor(WORKER_B)), 'NO_PENDING_PROOF');
  await h.engine.startStep(run2, 'sub', W);
  const childRunId = stepOf(h, run2, 'sub').childRunId;
  await signOff(h, childRunId, 'inner');
  assert.deepEqual([stepOf(h, run2, 'sub').status, h.engine.getRun(run2).status], ['done', 'done']);
});

test("a child run's reopen propagates into the parent but stops at the parent's decision", async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const { runId } = await startRunOf(h, [phase('one', [
    step('s', 'subprotocol', { protocolId: child.id }), decision('dd', { dependsOn: ['s'] }), step('sa', 'freeform', { ...when('dd', 'a'), dependsOn: ['dd'] }),
  ])]);
  await h.engine.startStep(runId, 's', W);
  const childRunId = stepOf(h, runId, 's').childRunId;
  await signOff(h, childRunId, 'inner');
  await decide(h, runId, 'dd', 'a');
  await signOff(h, runId, 'sa');
  assert.equal(h.engine.getRun(runId).status, 'done');
  await h.engine.reopen(childRunId, 'inner', { reason: 'redo' }, C);
  assert.deepEqual(statuses(h, runId, ['s', 'dd', 'sa']), { s: 'in-progress', dd: 'done', sa: 'done' });
});

test('re-locking a later phase keeps its done decision and the branch it skipped', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [phase('one', [step('p1')]), phase('two', [decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))])]);
  await signOff(h, runId, 'p1');
  await decide(h, runId, 'd', 'a');
  await h.engine.reopen(runId, 'p1', { reason: 'redo' }, C);
  assert.equal(view(h, runId).phases[1].status, 'locked');
  assert.deepEqual(statuses(h, runId, ['d', 'sa', 'sb']), { d: 'done', sa: 'locked', sb: 'skipped' });
});

test('progress counts skipped steps and phases apart from done and complete ones', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [
    phase('one', [decision('d'), step('sa', 'freeform', when('d', 'a')), step('sb', 'freeform', when('d', 'b'))]),
    { ...phase('two', [step('x'), step('y')]), ...when('d', 'b') },
  ]);
  await decide(h, runId, 'd', 'a');
  assert.deepEqual(view(h, runId).progress, { steps: 5, stepsDone: 1, stepsSkipped: 3, phases: 2, phasesComplete: 0, phasesSkipped: 1 });
  await signOff(h, runId, 'sa');
  const v = view(h, runId);
  assert.deepEqual(v.progress, { steps: 5, stepsDone: 2, stepsSkipped: 3, phases: 2, phasesComplete: 1, phasesSkipped: 1 });
  assert.equal(v.status, 'done');
});

test('in a still-locked later phase a pending or skipped step is refused CONDITION_PENDING / STEP_SKIPPED before PHASE_LOCKED', async () => {
  const h = await makeEngine();
  const { runId } = await startRunOf(h, [
    phase('one', [decision('d'), step('other')]),
    phase('two', [step('sa', 'human', when('d', 'a')), step('sb', 'command', { command: { shell: 'true' }, ...when('d', 'b') }), step('plain')]),
  ]);
  await refused(h.engine.startStep(runId, 'plain', W), 'PHASE_LOCKED');
  await refused(h.engine.startStep(runId, 'sa', W), 'CONDITION_PENDING');
  await refused(h.engine.humanSignoff(runId, 'sa', { proof: 'p' }, HUMAN), 'CONDITION_PENDING');
  await refused(h.engine.runCheck(runId, 'sb', W), 'CONDITION_PENDING');
  await decide(h, runId, 'd', 'a');
  assert.equal(view(h, runId).phases[1].status, 'locked', 'phase two is still locked: other is not done');
  await refused(h.engine.startStep(runId, 'sb', W), 'STEP_SKIPPED');
  await refused(h.engine.runCheck(runId, 'sb', W), 'STEP_SKIPPED');
  await refused(h.engine.humanSignoff(runId, 'sa', { proof: 'p' }, HUMAN), 'PHASE_LOCKED');
});
