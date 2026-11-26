import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { HTTP_STATUS } from '../src/errors.js';
import { CONDUCTOR, WORKER_A, actor, api, cleanup, makeEngine, phase, protocolBody, startServer, step } from './_helpers.mjs';

afterEach(cleanup);

async function setup() {
  const h = await makeEngine();
  const s = await startServer(h);
  const call = (method, p, body) => api(s.url, method, `/api${p}`, body);
  return { h, s, call };
}

test('the protocol routes create, read, update with revision and delete', async () => {
  const { call } = await setup();
  const body = protocolBody([phase('one', [step('a')])]);
  const created = await call('POST', '/protocols', body);
  assert.equal(created.status, 201);
  const { id, revision } = created.json.protocol;
  assert.equal(revision, 1);
  assert.equal((await call('GET', '/protocols')).json.protocols[0].id, id);
  assert.equal((await call('GET', `/protocols/${id}`)).json.protocol.name, 'Test protocol');
  const put = await call('PUT', `/protocols/${id}`, { ...body, name: 'Renamed', revision: 1 });
  assert.deepEqual([put.status, put.json.protocol.revision, put.json.protocol.name], [200, 2, 'Renamed']);
  const stale = await call('PUT', `/protocols/${id}`, { ...body, revision: 1 });
  assert.deepEqual([stale.status, stale.json.code], [409, 'REVISION_CONFLICT']);
  const bad = await call('POST', '/protocols', { name: '', phases: [] });
  assert.deepEqual([bad.status, bad.json.code], [400, 'DEFINITION_INVALID']);
  assert.ok(bad.json.details.errors.length >= 2);
  assert.equal((await call('DELETE', `/protocols/${id}`)).status, 204);
  assert.deepEqual([(await call('GET', `/protocols/${id}`)).status], [404]);
});

test('the run routes start, read (with trails and definition), patch, sign off, reopen and delete', async () => {
  const { h, call } = await setup();
  const p = (await call('POST', '/protocols', protocolBody([phase('one', [step('a'), step('ok', 'human')])]))).json.protocol;
  const started = await call('POST', '/runs', { protocolId: p.id, project: 'demo' });
  assert.equal(started.status, 201);
  const runId = started.json.run.id;
  assert.equal(started.json.run.conductorSessionId, null);
  const patched = await call('PATCH', `/runs/${runId}`, { conductorSessionId: CONDUCTOR.sessionId, title: 'Release 1.2' });
  assert.deepEqual([patched.json.run.conductorSessionId, patched.json.run.title], [CONDUCTOR.sessionId, 'Release 1.2']);
  await h.engine.submitProof(runId, 'a', { proof: 'a done', accept: true }, actor(CONDUCTOR));
  const signed = await call('POST', `/runs/${runId}/steps/ok/signoff`, { proof: 'looks right' });
  assert.equal(signed.status, 200);
  assert.deepEqual([signed.json.step.status, signed.json.run.status], ['done', 'done']);
  const full = await call('GET', `/runs/${runId}`);
  assert.equal(full.json.run.definition.phases[0].steps.length, 2);
  assert.ok(full.json.run.phases[0].steps.every((s) => Array.isArray(s.trail)));
  const reopened = await call('POST', `/runs/${runId}/steps/a/reopen`, { reason: 'human reopened' });
  assert.deepEqual([reopened.json.step.status, reopened.json.run.status], ['in-progress', 'active']);
  assert.equal((await call('GET', '/runs')).json.runs.length, 1);
  assert.equal((await call('GET', '/runs?status=done')).json.runs.length, 0);
  assert.equal((await call('DELETE', `/runs/${runId}`)).status, 204);
  assert.equal((await call('GET', `/runs/${runId}`)).status, 404);
});

test('POST check answers 202 with the check running and the result arrives later', async () => {
  const { h, call } = await setup();
  const p = (await call('POST', '/protocols', protocolBody([phase('one', [step('t', 'command', { command: { shell: 'true' } })])]))).json.protocol;
  const runId = (await call('POST', '/runs', { protocolId: p.id, project: 'demo', conductorSessionId: CONDUCTOR.sessionId })).json.run.id;
  const r = await call('POST', `/runs/${runId}/steps/t/check`);
  assert.equal(r.status, 202);
  assert.equal(r.json.step.check.status, 'running');
  await h.engine.idle();
  assert.equal(h.engine.getRun(runId).steps.t.status, 'done');
});

test('PATCH assigns the run tree root; DELETE of a child run is CHILD_RUN', async () => {
  const { h, call } = await setup();
  const child = (await call('POST', '/protocols', protocolBody([phase('x', [step('inner')])], 'Child'))).json.protocol;
  const p = (await call('POST', '/protocols', protocolBody([phase('one', [step('s', 'subprotocol', { protocolId: child.id })])]))).json.protocol;
  const runId = (await call('POST', '/runs', { protocolId: p.id })).json.run.id;
  await h.engine.startStep(runId, 's', actor(WORKER_A));
  const childRunId = h.engine.getRun(runId).steps.s.childRunId;
  const patched = await call('PATCH', `/runs/${childRunId}`, { conductorSessionId: CONDUCTOR.sessionId });
  assert.equal(patched.json.run.conductorSessionId, CONDUCTOR.sessionId);
  assert.equal(h.engine.getRun(runId).conductorSessionId, CONDUCTOR.sessionId, 'stored on the root');
  assert.equal(h.engine.getRun(childRunId).conductorSessionId, null);
  const del = await call('DELETE', `/runs/${childRunId}`);
  assert.deepEqual([del.status, del.json.code], [409, 'CHILD_RUN']);
  assert.equal((await call('DELETE', `/runs/${runId}`)).status, 204);
  assert.equal((await call('GET', `/runs/${childRunId}`)).status, 404, 'descendants are deleted with the root');
});

test('each refusal code maps to its documented HTTP status', async () => {
  const { call } = await setup();
  const p = (await call('POST', '/protocols', protocolBody([phase('one', [step('a'), step('ok', 'human', { artifactsRequired: true })]), phase('two', [step('late', 'human')])]))).json.protocol;
  const runId = (await call('POST', '/runs', { protocolId: p.id })).json.run.id;
  const cases = [
    [await call('GET', '/runs/r-0000000000'), 'RUN_UNKNOWN'],
    [await call('GET', '/protocols/p-0000000000'), 'PROTOCOL_UNKNOWN'],
    [await call('POST', `/runs/${runId}/steps/nope/signoff`, { proof: 'x' }), 'STEP_UNKNOWN'],
    [await call('POST', `/runs/${runId}/steps/a/signoff`, { proof: 'x' }), 'WRONG_STEP_TYPE'],
    [await call('POST', `/runs/${runId}/steps/late/signoff`, { proof: 'x' }), 'PHASE_LOCKED'],
    [await call('POST', `/runs/${runId}/steps/ok/signoff`, { proof: 'x' }), 'ARTIFACTS_REQUIRED'],
    [await call('POST', `/runs/${runId}/steps/ok/signoff`, { proof: 'x', artifacts: [{ path: '/abs' }] }), 'ARTIFACT_INVALID'],
    [await call('POST', `/runs/${runId}/steps/ok/signoff`, {}), 'INVALID_ARGUMENT'],
    [await call('POST', `/runs/${runId}/steps/a/reopen`, { reason: 'x' }), 'INVALID_TRANSITION'],
    [await call('POST', `/runs/${runId}/steps/ok/signoff`, { proof: 'x', artifacts: [{ path: 'f' }] }), 'TARGET_MISSING'],
    [await call('POST', '/runs', { protocolId: 'p-0000000000' }), 'PROTOCOL_UNKNOWN'],
    [await call('PATCH', `/runs/${runId}`, { colour: 'red' }), 'INVALID_ARGUMENT'],
  ];
  for (const [res, code] of cases) {
    assert.equal(res.json.code, code);
    assert.equal(res.status, HTTP_STATUS[code], `${code} → ${HTTP_STATUS[code]}`);
  }
  const malformed = await fetch(`${(await setup()).s.url}/api/protocols`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, 'INVALID_ARGUMENT');
});

test('POST /api/mcp answers a cc forward envelope', async () => {
  const { call } = await setup();
  const r = await call('POST', '/mcp', { tool: 'list_protocols', arguments: {}, caller: CONDUCTOR, format: 'json' });
  assert.deepEqual([r.status, r.json.structured.protocols], [200, []]);
  assert.equal((await call('POST', '/mcp', {})).status, 400);
});

test('/api/conductors lists only live .conduct sessions; an unreachable cc is CONDUCTOR_UNAVAILABLE', async () => {
  const { h, call } = await setup();
  h.cc.setInstances([
    { sessionId: 'c1', project: '.conduct', status: 'running', displayLabel: 'Conductor one' },
    { sessionId: 'c2', project: '.conduct', status: 'exited', displayLabel: 'Old' },
    { sessionId: 'c3', project: '.conduct', status: 'crashed' },
    { sessionId: 'w1', project: 'demo', status: 'running' },
  ]);
  const r = await call('GET', '/conductors');
  assert.deepEqual(r.json, { conductors: [{ sessionId: 'c1', displayLabel: 'Conductor one', status: 'running' }] });
  await h.cc.close();
  const down = await call('GET', '/conductors');
  assert.deepEqual([down.status, down.json.code], [502, 'CONDUCTOR_UNAVAILABLE']);
});

test('SSE emits an event after a committed change', async () => {
  const { s, call } = await setup();
  const ac = new AbortController();
  const res = await fetch(`${s.url}/api/events`, { signal: ac.signal });
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const next = async () => {
    while (!buf.includes('data: ')) buf += decoder.decode((await reader.read()).value);
  };
  const created = (await call('POST', '/protocols', protocolBody([phase('one', [step('a')])]))).json.protocol;
  await next();
  const event = JSON.parse(/data: (.*)\n\n/.exec(buf)[1]);
  assert.deepEqual(event, { type: 'protocol', id: created.id });
  ac.abort();
});
