import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HTTP_STATUS } from '../src/errors.js';
import { HTTP_BODY_MAX_BYTES } from '../src/limits.js';
import { ANON, CONDUCTOR, OTHER_CONDUCTOR, WORKER_A, WORKER_B, WORKER_C, actor, api, cleanup, makeEngine, phase, protocolBody, startServer, step } from './_helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

// The status table in docs/protocol.md ("Refusal codes → HTTP status"): code → status.
function documentedStatuses() {
  const doc = readFileSync(path.join(ROOT, 'docs', 'protocol.md'), 'utf8');
  const section = doc.slice(doc.indexOf('### Refusal codes → HTTP status'));
  const table = section.slice(0, section.indexOf('\n## '));
  const out = {};
  for (const m of table.matchAll(/^\| (\d{3}) \| (.*) \|$/gm)) {
    for (const t of m[2].matchAll(/`([A-Z_]+)`/g)) out[t[1]] = Number(m[1]);
  }
  return out;
}

test('the documented refusal-status table equals HTTP_STATUS, code for code', () => {
  assert.deepEqual(documentedStatuses(), { ...HTTP_STATUS });
});

test('every refusal code is driven through the HTTP API or POST /api/mcp, and each HTTP refusal answers its documented status', async () => {
  const documented = documentedStatuses();
  const { h, call } = await setup();
  const seen = new Set();
  const viaHttp = (res, code) => {
    assert.equal(res.json?.code, code, `expected ${code}, got ${JSON.stringify(res.json)}`);
    assert.equal(res.status, documented[code], `${code} answers ${documented[code]}`);
    seen.add(code);
  };
  const mcp = async (tool, args, caller, code) => {
    const res = await call('POST', '/mcp', { tool, arguments: args, caller, format: 'json' });
    assert.equal(res.status, 200);
    assert.equal(res.json.code, code, `${tool}: expected ${code}, got ${JSON.stringify(res.json)}`);
    seen.add(code);
  };

  let releaseCheck;
  h.cc.setExec((body) => (body.argv
    ? { status: 200, json: { exitCode: 93, stdout: '', stderr: '', durationMs: 1 } }
    : new Promise((r) => { releaseCheck = () => r({ status: 200, json: { exitCode: 0, stdout: '', stderr: '', durationMs: 1 } }); })));
  const child = (await call('POST', '/protocols', protocolBody([phase('x', [step('inner')])], 'Child'))).json.protocol;
  const p = (await call('POST', '/protocols', protocolBody([
    phase('one', [
      step('a'), step('f'), step('ok', 'human', { artifactsRequired: true }), step('dep', 'human', { dependsOn: ['a'] }),
      step('cl', 'checklist', { items: [{ id: 'x', text: 'X' }] }), step('s', 'subprotocol', { protocolId: child.id }),
      step('t', 'command', { command: { shell: 'true' } }), step('q', 'quorum', { quorum: { required: 2, of: 3 } }),
      step('q1', 'quorum', { quorum: { required: 1, of: 1 }, dependsOn: ['a'] }),
    ]),
    phase('two', [step('late', 'human')]),
  ]))).json.protocol;
  const runId = (await call('POST', '/runs', { protocolId: p.id, project: 'demo', conductorSessionId: CONDUCTOR.sessionId })).json.run.id;
  const bare = (await call('POST', '/runs', { protocolId: p.id })).json.run.id;
  const st = (stepId, verb) => `/runs/${runId}/steps/${stepId}/${verb}`;

  // HTTP-reachable refusals.
  viaHttp(await call('PATCH', `/runs/${runId}`, { colour: 'red' }), 'INVALID_ARGUMENT');
  viaHttp(await call('POST', '/protocols', { name: 'x'.repeat(HTTP_BODY_MAX_BYTES) }), 'PAYLOAD_TOO_LARGE');
  viaHttp(await call('POST', '/protocols', { name: '', phases: [] }), 'DEFINITION_INVALID');
  viaHttp(await call('POST', st('ok', 'signoff'), { proof: 'x', artifacts: [{ path: '/abs' }] }), 'ARTIFACT_INVALID');
  viaHttp(await call('POST', st('ok', 'signoff'), { proof: 'x' }), 'ARTIFACTS_REQUIRED');
  viaHttp(await call('GET', '/protocols/p-0000000000'), 'PROTOCOL_UNKNOWN');
  viaHttp(await call('GET', '/runs/r-0000000000'), 'RUN_UNKNOWN');
  viaHttp(await call('POST', st('nope', 'signoff'), { proof: 'x' }), 'STEP_UNKNOWN');
  viaHttp(await call('POST', st('cl', 'reopen'), { itemId: 'ghost', reason: 'x' }), 'ITEM_UNKNOWN');
  viaHttp(await call('POST', st('late', 'signoff'), { proof: 'x' }), 'PHASE_LOCKED');
  viaHttp(await call('POST', st('dep', 'signoff'), { proof: 'x' }), 'DEPS_INCOMPLETE');
  viaHttp(await call('POST', st('a', 'reopen'), { reason: 'x' }), 'INVALID_TRANSITION');
  viaHttp(await call('POST', st('a', 'signoff'), { proof: 'x' }), 'WRONG_STEP_TYPE');
  viaHttp(await call('POST', st('s', 'reopen'), { reason: 'x' }), 'DERIVED_STEP');
  viaHttp(await call('PUT', `/protocols/${p.id}`, { ...protocolBody([phase('one', [step('a')])]), revision: 99 }), 'REVISION_CONFLICT');
  viaHttp(await call('DELETE', `/protocols/${child.id}`), 'PROTOCOL_IN_USE');
  viaHttp(await call('POST', `/runs/${bare}/steps/t/check`), 'TARGET_MISSING');
  viaHttp(await call('POST', st('ok', 'signoff'), { proof: 'x', artifacts: [{ path: 'missing.txt' }] }), 'ARTIFACT_UNREADABLE');
  assert.equal((await call('POST', st('t', 'check'))).status, 202);
  viaHttp(await call('POST', st('t', 'check')), 'CHECK_RUNNING');
  releaseCheck();
  await h.engine.idle();
  await h.engine.startStep(runId, 's', actor(WORKER_A));
  viaHttp(await call('DELETE', `/runs/${h.engine.getRun(runId).steps.s.childRunId}`), 'CHILD_RUN');

  // Decisions and conditions: a human-decided decision with one step per branch.
  const dp = (await call('POST', '/protocols', protocolBody([phase('one', [
    step('d', 'decision', { decision: { question: 'Which?', decider: 'human', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }),
    step('sa', 'human', { when: { step: 'd', options: ['a'] } }), step('sb', 'human', { when: { step: 'd', options: ['b'] } }),
  ])]))).json.protocol;
  const drun = (await call('POST', '/runs', { protocolId: dp.id })).json.run.id;
  const dst = (stepId, verb) => `/runs/${drun}/steps/${stepId}/${verb}`;
  viaHttp(await call('POST', dst('sa', 'signoff'), { proof: 'x' }), 'CONDITION_PENDING');
  viaHttp(await call('POST', dst('d', 'signoff'), { proof: 'x', option: 'zzz' }), 'OPTION_UNKNOWN');
  assert.equal((await call('POST', dst('d', 'signoff'), { proof: 'A it is', option: 'a' })).status, 200);
  viaHttp(await call('POST', dst('sb', 'signoff'), { proof: 'x' }), 'STEP_SKIPPED');
  viaHttp(await call('POST', dst('d', 'reopen'), { reason: 'x' }), 'DECISION_FINAL');

  // MCP-only refusals, through the same HTTP endpoint cc forwards to.
  await mcp('start_step', { runId, stepId: 'f' }, ANON, 'CALLER_ANONYMOUS');
  await mcp('claim_run', { runId }, WORKER_A, 'NOT_CONDUCTOR');
  await mcp('submit_proof', { runId, stepId: 'f', proof: 'p', accept: true }, WORKER_A, 'NOT_ASSIGNED_CONDUCTOR');
  await mcp('submit_proof', { runId, stepId: 'ok', proof: 'p' }, WORKER_A, 'HUMAN_ONLY');
  await mcp('submit_proof', { runId, stepId: 'f', proof: 'p', artifacts: [{ path: 'x', project: 'other' }] }, WORKER_A, 'ARTIFACT_TARGET_FORBIDDEN');
  await mcp('review_proof', { runId, stepId: 'f', verdict: 'accept' }, CONDUCTOR, 'NO_PENDING_PROOF');
  await mcp('submit_proof', { runId, stepId: 'cl', proof: 'final' }, WORKER_A, 'CHECKLIST_INCOMPLETE');
  await mcp('claim_run', { runId }, OTHER_CONDUCTOR, 'ASSIGNED_ELSEWHERE');
  await h.engine.submitProof(runId, 'q', { proof: 'q' }, actor(WORKER_A));
  await mcp('attest', { runId, stepId: 'q', verdict: 'approve' }, CONDUCTOR, 'NOT_WORKER');
  await mcp('attest', { runId, stepId: 'q', verdict: 'approve' }, WORKER_A, 'SUBMITTER_CANNOT_ATTEST');
  await h.engine.attest(runId, 'q', { verdict: 'approve' }, actor(WORKER_B));
  await mcp('attest', { runId, stepId: 'q', verdict: 'approve' }, WORKER_B, 'ALREADY_ATTESTED');
  await h.engine.submitProof(runId, 'q1', { proof: 'q1' }, actor(WORKER_A));
  await h.engine.attest(runId, 'q1', { verdict: 'approve' }, actor(WORKER_B));
  await mcp('attest', { runId, stepId: 'q1', verdict: 'approve' }, WORKER_C, 'QUORUM_CLOSED');

  // An unexpected throw: 500 INTERNAL over HTTP, with a fixed message.
  const broken = await startServer({ ...h, engine: { ...h.engine, listProtocols() { throw new Error('secret detail'); } } });
  const internal = await api(broken.url, 'GET', '/api/protocols');
  viaHttp(internal, 'INTERNAL');
  assert.doesNotMatch(internal.text, /secret detail/);

  // A stream past the cap.
  const capped = await startServer(h, { sseMaxClients: 1 });
  const ac = new AbortController();
  const first = await fetch(`${capped.url}/api/events`, { signal: ac.signal });
  assert.equal(first.status, 200);
  viaHttp(await api(capped.url, 'GET', '/api/events'), 'TOO_MANY_STREAMS');
  ac.abort();

  await h.cc.close();
  viaHttp(await call('GET', '/conductors'), 'CONDUCTOR_UNAVAILABLE');

  assert.deepEqual([...seen].sort(), Object.keys(HTTP_STATUS).sort(), 'every refusal code was driven');
});

test('a body just over HTTP_BODY_MAX_BYTES is 413 PAYLOAD_TOO_LARGE; one just under is parsed', async () => {
  const { s } = await setup();
  const send = (bytes) => {
    const body = `{"name":"${'x'.repeat(bytes - '{"name":""}'.length)}"}`;
    assert.equal(Buffer.byteLength(body), bytes);
    return fetch(`${s.url}/api/protocols`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  };
  const over = await send(HTTP_BODY_MAX_BYTES + 1);
  assert.equal(over.status, 413);
  assert.equal((await over.json()).code, 'PAYLOAD_TOO_LARGE');
  const under = await send(HTTP_BODY_MAX_BYTES);
  assert.equal(under.status, 400, 'parsed, then refused by validation');
  assert.equal((await under.json()).code, 'DEFINITION_INVALID');
});

test('an HTTP refusal message is terminal-safe: an ESC in a run id never reaches the caller', async () => {
  const { call } = await setup();
  const r = await call('GET', '/runs/%1B%5B31mr-x');
  assert.equal(r.json.code, 'RUN_UNKNOWN');
  assert.ok(!r.json.error.includes(String.fromCharCode(0x1b)));
  assert.match(r.json.error, /\[31mr-x/);
});

test('a malformed JSON body is 400 INVALID_ARGUMENT', async () => {
  const { s } = await setup();
  const res = await fetch(`${s.url}/api/protocols`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'INVALID_ARGUMENT');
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
