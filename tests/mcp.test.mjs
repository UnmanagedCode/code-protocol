import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcp } from '../src/mcp.js';
import { validate } from './_jsonSchemaSubset.mjs';
import { ANON, CONDUCTOR, HUMAN, WORKER_A, WORKER_B, cleanup, makeEngine, phase, protocolBody, step } from './_helpers.mjs';

afterEach(cleanup);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'conductor.plugin.json'), 'utf8'));
const toolSchema = (name) => manifest.mcp.tools.find((t) => t.name === name).outputSchema;

async function setup() {
  const h = await makeEngine();
  const mcp = createMcp(h.engine);
  const call = async (tool, args, caller = CONDUCTOR, format = 'json') => {
    const r = await mcp.handle({ tool, arguments: args, caller, format });
    assert.equal(r.status, 200);
    if (format === 'json' && !r.body.code) {
      const errors = validate(toolSchema(tool), r.body.structured);
      assert.deepEqual(errors, [], `${tool} reply matches its outputSchema`);
    }
    return r.body;
  };
  return { h, mcp, call };
}

test("the dispatch map's tool names equal the manifest's in both directions", async () => {
  const { mcp } = await setup();
  assert.deepEqual([...mcp._toolNames()].sort(), manifest.mcp.tools.map((t) => t.name).sort());
});

test('envelope errors are HTTP 400; unknown tools and refusals are 200 {error, code}', async () => {
  const { mcp } = await setup();
  assert.equal((await mcp.handle({ arguments: {} })).status, 400);
  assert.equal((await mcp.handle({ tool: 'list_runs', format: 'xml' })).status, 400);
  const unknown = await mcp.handle({ tool: 'constructor', caller: CONDUCTOR });
  assert.deepEqual([unknown.status, unknown.body.code], [200, 'TOOL_UNKNOWN']);
  const refused = await mcp.handle({ tool: 'get_run', arguments: { runId: 'r-0000000000' }, caller: CONDUCTOR, format: 'json' });
  assert.equal(refused.status, 200);
  assert.equal(refused.body.code, 'RUN_UNKNOWN');
  assert.equal(typeof refused.body.error, 'string');
  assert.equal('structured' in refused.body, false);
});

test("every tool's json reply validates against its manifest outputSchema across a full walk", async () => {
  const { h, call } = await setup();
  h.cc.setExec(() => ({ status: 200, json: { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 3 } }));
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const p = await h.engine.createProtocol(protocolBody([
    phase('one', [
      step('free', 'freeform', { artifactsRequired: true }),
      step('list', 'checklist', { items: [{ id: 'i1', text: 'item one' }] }),
      step('cmd', 'command', { command: { shell: 'true' } }),
      step('q', 'quorum', { quorum: { required: 1, of: 1 } }),
      step('sub', 'subprotocol', { protocolId: child.id }),
      step('hum', 'human'),
    ]),
  ]));
  await call('list_protocols', {});
  await call('describe_protocol', { protocolId: p.id });
  const { structured: { run } } = await call('start_run', { protocolId: p.id, project: 'demo' });
  await call('list_runs', { status: 'all' });
  await call('submit_proof', { runId: run.id, stepId: 'free', proof: 'p', artifacts: [{ content: 'c', label: 'l' }] }, WORKER_A);
  await call('review_proof', { runId: run.id, stepId: 'free', verdict: 'accept' });
  await call('submit_proof', { runId: run.id, stepId: 'list', itemId: 'i1', proof: 'p', accept: true });
  await call('submit_proof', { runId: run.id, stepId: 'list', proof: 'final' });
  await call('review_proof', { runId: run.id, stepId: 'list', verdict: 'reject', reason: 'more' });
  await call('run_check', { runId: run.id, stepId: 'cmd' }, WORKER_A);
  await call('submit_proof', { runId: run.id, stepId: 'q', proof: 'q' }, WORKER_A);
  await call('attest', { runId: run.id, stepId: 'q', verdict: 'approve' }, WORKER_B);
  await call('start_step', { runId: run.id, stepId: 'sub' }, WORKER_A);
  await h.engine.humanSignoff(run.id, 'hum', { proof: 'ok' }, HUMAN);
  await call('reopen_step', { runId: run.id, stepId: 'free', reason: 'again' });
  await call('claim_run', { runId: run.id });
  const full = await call('get_run', { runId: run.id });
  assert.equal(full.structured.run.phases[0].steps.length, 6);
  for (const s of ['free', 'list', 'cmd', 'q', 'sub', 'hum']) await call('get_run', { runId: run.id, stepId: s });
});

test('text replies are {text}', async () => {
  const { h, call } = await setup();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')]), phase('two', [step('b')])]));
  const start = await call('start_run', { protocolId: p.id }, CONDUCTOR, 'text');
  assert.deepEqual(Object.keys(start), ['text']);
  const runId = /run (r-[0-9a-f]{10})/.exec(start.text)[1];
  assert.match(start.text, /## Phase two \[locked\]/);
  const sub = await call('submit_proof', { runId, stepId: 'a', proof: 'did it', accept: true }, CONDUCTOR, 'text');
  assert.match(sub.text, /^step a: done · run active \(1\/2 steps\)$/);
  const detail = await call('get_run', { runId, stepId: 'a' }, CONDUCTOR, 'text');
  assert.match(detail.text, /signed-off/);
  assert.match(detail.text, /did it/);
  for (const tool of ['list_protocols', 'list_runs']) assert.deepEqual(Object.keys(await call(tool, {}, CONDUCTOR, 'text')), ['text']);
});

test('caller identity reaches the engine: a .conduct caller is a conductor, others workers, a null session anonymous', async () => {
  const { h, mcp, call } = await setup();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])]));
  assert.equal((await call('start_run', { protocolId: p.id }, WORKER_A)).code, 'NOT_CONDUCTOR');
  assert.equal((await call('start_run', { protocolId: p.id }, ANON)).code, 'CALLER_ANONYMOUS');
  assert.equal((await mcp.handle({ tool: 'start_run', arguments: { protocolId: p.id }, format: 'json' })).body.code, 'CALLER_ANONYMOUS', 'no caller at all is anonymous');
  const { structured: { run } } = await call('start_run', { protocolId: p.id }, CONDUCTOR);
  assert.equal(run.conductorSessionId, CONDUCTOR.sessionId);
  assert.equal((await call('list_runs', {}, ANON)).structured.runs.length, 1, 'reads allow anonymous callers');
  assert.equal((await call('submit_proof', { runId: run.id, stepId: 'a', proof: 'x', accept: true }, WORKER_A)).code, 'NOT_ASSIGNED_CONDUCTOR');
});

test('text replies strip C0/C1 control characters except newline and tab; json keeps them', async () => {
  const { h, call } = await setup();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a', 'freeform', { title: 'Title\u001b]0;pwned\u0007' })])]));
  const { structured: { run } } = await call('start_run', { protocolId: p.id });
  const proof = 'line one\n\tindented \u001b[2J\u009bcleared\r';
  await call('submit_proof', { runId: run.id, stepId: 'a', proof }, WORKER_A);
  for (const args of [{ runId: run.id }, { runId: run.id, stepId: 'a' }]) {
    const { text } = await call('get_run', args, CONDUCTOR, 'text');
    assert.doesNotMatch(text, /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/);
    assert.match(text, /Title\]0;pwned/);
  }
  const { text } = await call('get_run', { runId: run.id, stepId: 'a' }, CONDUCTOR, 'text');
  assert.match(text, /line one\n\s+\tindented \[2Jcleared/);
  const json = await call('get_run', { runId: run.id, stepId: 'a' });
  assert.equal(json.structured.step.submission.proof, proof, 'json is untouched');
});

test('an unexpected throw is INTERNAL with a fixed message; the detail goes to the log only', async () => {
  const h = await makeEngine();
  const logged = [];
  const mcp = createMcp({ ...h.engine, listProtocols() { throw new Error('secret detail'); } }, { log: { error: (...a) => logged.push(a) } });
  const r = await mcp.handle({ tool: 'list_protocols', arguments: {}, caller: CONDUCTOR, format: 'json' });
  assert.equal(r.body.code, 'INTERNAL');
  assert.doesNotMatch(r.body.error, /secret detail/);
  assert.match(String(logged[0][1]), /secret detail/);
});

test('refusal messages and details strings are terminal-safe in both formats: an ESC or bidi override in a runId, an unknown tool name or an artifact project never reaches the caller', async () => {
  const { h, mcp, call } = await setup();
  const ESC = String.fromCharCode(0x1b);
  const RLO = String.fromCharCode(0x202e);
  const badRun = `${ESC}[31mr-${RLO}x`;
  for (const format of ['json', 'text']) {
    const r = await mcp.handle({ tool: 'get_run', arguments: { runId: badRun }, caller: CONDUCTOR, format });
    assert.equal(r.body.code, 'RUN_UNKNOWN');
    assert.ok(!r.body.error.includes(ESC) && !r.body.error.includes(RLO), format);
    assert.match(r.body.error, /\[31mr-x/);
  }
  for (const format of ['json', 'text']) {
    const r = await mcp.handle({ tool: `ev${ESC}[2Jil${RLO}`, arguments: {}, caller: CONDUCTOR, format });
    assert.equal(r.body.code, 'TOOL_UNKNOWN');
    assert.ok(!r.body.error.includes(ESC) && !r.body.error.includes(RLO), `unknown tool name, ${format}`);
    assert.match(r.body.error, /ev\[2Jil/);
  }
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])]));
  const { structured: { run } } = await call('start_run', { protocolId: p.id, project: 'demo' });
  const forbidden = await call('submit_proof', { runId: run.id, stepId: 'a', proof: 'x', artifacts: [{ path: 'f', project: `ot${ESC}her` }] }, WORKER_A);
  assert.equal(forbidden.code, 'ARTIFACT_TARGET_FORBIDDEN');
  assert.equal(forbidden.details.project, 'other');
  assert.ok(!forbidden.error.includes(ESC));
});

test('text mutation lines carry the documented check and child-run suffixes', async () => {
  const { h, call } = await setup();
  h.cc.setExec(() => ({ status: 200, json: { exitCode: 3, stdout: '', stderr: '', durationMs: 1 } }));
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('t', 'command', { command: { shell: 'false' } }), step('s', 'subprotocol', { protocolId: child.id })])]));
  const { structured: { run } } = await call('start_run', { protocolId: p.id, project: 'demo' });
  const check = await call('run_check', { runId: run.id, stepId: 't' }, WORKER_A, 'text');
  assert.equal(check.text, 'step t: in-progress · check failed (exit 3) · run active (0/2 steps)');
  const started = await call('start_step', { runId: run.id, stepId: 's' }, WORKER_A, 'text');
  const childRunId = h.engine.getRun(run.id).steps.s.childRunId;
  assert.equal(started.text, `step s: in-progress · child run ${childRunId} · run active (0/2 steps)`);
});

test('decision protocols: json replies validate against the outputSchemas through pending, skipped and chosen; text shows them', async () => {
  const { h, call } = await setup();
  const decision = (id, decider, extra = {}) => step(id, 'decision', { decision: { question: `Which way for ${id}?`, decider, options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }] }, ...extra });
  const p = await h.engine.createProtocol(protocolBody([
    phase('one', [decision('d', 'worker'), step('sa', 'freeform', { when: { step: 'd', options: ['a'] } }), step('sb', 'freeform', { when: { step: 'd', options: ['b'] } })]),
    { ...phase('two', [decision('h', 'human'), step('ha', 'freeform', { when: { step: 'h', options: ['a'] } })]), when: { step: 'd', options: ['a'] } },
    { ...phase('three', [step('late')]), when: { step: 'd', options: ['b'] } },
  ]));
  const described = await call('describe_protocol', { protocolId: p.id });
  assert.deepEqual(described.structured.protocol.phases[1].when, { step: 'd', options: ['a'] });
  const descText = await call('describe_protocol', { protocolId: p.id }, CONDUCTOR, 'text');
  assert.match(descText.text, /## 2\. Phase two \[two\] when d ∈ \{a\}/);
  assert.match(descText.text, /- sa — Step sa \(freeform\) — when d ∈ \{a\}/);
  assert.match(descText.text, /- d — Step d \(decision\) — decides \(worker\): Which way for d\? — a: Option A \| b: Option B/);
  const { structured: { run } } = await call('start_run', { protocolId: p.id, project: 'demo' });
  const pending = await call('get_run', { runId: run.id });
  assert.equal(pending.structured.run.phases[0].steps[1].status, 'pending');
  const pendingText = await call('get_run', { runId: run.id }, CONDUCTOR, 'text');
  assert.match(pendingText.text, /\[pending\] sa — Step sa \(freeform\)\n {2}waiting on decision d/);
  assert.match(pendingText.text, /decision \(worker\): options a=Option A, b=Option B; chosen: none/);
  assert.equal((await call('submit_proof', { runId: run.id, stepId: 'd', proof: 'p' }, WORKER_A)).code, 'INVALID_ARGUMENT');
  await call('submit_proof', { runId: run.id, stepId: 'd', option: 'a', proof: 'A is simpler' }, WORKER_A);
  assert.match((await call('get_run', { runId: run.id }, CONDUCTOR, 'text')).text, /proposed: a/);
  const accepted = await call('review_proof', { runId: run.id, stepId: 'd', verdict: 'accept' }, CONDUCTOR, 'text');
  assert.match(accepted.text, /^step d: done · chose a · run active \(1\/6 steps · 2 skipped\)$/);
  const chosen = await call('get_run', { runId: run.id });
  assert.equal(chosen.structured.run.phases[0].steps[0].decision.chosen, 'a');
  assert.equal(chosen.structured.run.phases[2].status, 'skipped');
  assert.equal((await call('submit_proof', { runId: run.id, stepId: 'h', option: 'a', proof: 'p' }, WORKER_A)).code, 'HUMAN_ONLY');
  const text = (await call('get_run', { runId: run.id }, CONDUCTOR, 'text')).text;
  assert.match(text, /\[skipped\] sb — Step sb \(freeform\)\n {2}not applicable: Step d chose Option A/);
  assert.match(text, /## Phase three \[skipped\]/);
  assert.match(text, /· 1\/6 steps · 2 skipped\n/);
  const detail = await call('get_run', { runId: run.id, stepId: 'd' }, CONDUCTOR, 'text');
  assert.match(detail.text, /option: a/);
  for (const s of ['d', 'sa', 'sb', 'h', 'ha', 'late']) await call('get_run', { runId: run.id, stepId: s });
  await call('list_runs', {});
  assert.match((await call('list_runs', {}, CONDUCTOR, 'text')).text, /1\/6 steps · 2 skipped/);
});

test('run parameters: list_protocols, describe_protocol and get_run show them in text, and every json reply matches its outputSchema', async () => {
  const { h, call } = await setup();
  const child = await h.engine.createProtocol({ name: 'Child', params: [{ id: 'n', label: 'Number', pattern: '[0-9]+' }], phases: [phase('x', [step('inner')])] });
  const p = await h.engine.createProtocol({
    name: 'Params', params: [{ id: 'ticket-id', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' }],
    phases: [phase('one', [step('s', 'freeform', { title: 'Fix {{ticket-id}}' }), step('sub', 'subprotocol', { protocolId: child.id, params: { n: '7' } })])],
  });
  const plain = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])], 'Plain'));
  const listed = await call('list_protocols', {});
  assert.deepEqual(listed.structured.protocols.find((x) => x.id === p.id).params, [{ id: 'ticket-id', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' }]);
  const listText = (await call('list_protocols', {}, CONDUCTOR, 'text')).text;
  assert.match(listText.split('\n').find((l) => l.startsWith(p.id)), /\(rev 1\) · params: ticket-id$/);
  assert.doesNotMatch(listText.split('\n').find((l) => l.startsWith(plain.id)), /params/);
  const described = (await call('describe_protocol', { protocolId: p.id }, CONDUCTOR, 'text')).text;
  assert.match(described, /\nparams:\n {2}ticket-id — Ticket \(pattern \[A-Z\]\+-\[0-9\]\+\)\n/);
  assert.match(described, /Fix \{\{ticket-id\}\}/);
  assert.match(described, /sub-protocol p-[0-9a-f]{10} with n=7/);
  await call('describe_protocol', { protocolId: p.id });
  const started = await call('start_run', { protocolId: p.id, params: { 'ticket-id': 'AB-12' } });
  const { run } = started.structured;
  assert.deepEqual(run.params, [{ id: 'ticket-id', label: 'Ticket', value: 'AB-12' }]);
  const runText = (await call('get_run', { runId: run.id }, CONDUCTOR, 'text')).text;
  assert.match(runText, /\nparams: ticket-id="AB-12"\n/);
  assert.match(runText, /Fix AB-12/);
  assert.doesNotMatch((await call('start_run', { protocolId: plain.id }, CONDUCTOR, 'text')).text, /params:/);
  await call('claim_run', { runId: run.id });
  await call('start_step', { runId: run.id, stepId: 'sub' }, WORKER_A);
  await call('get_run', { runId: run.id, stepId: 's' });
});

test('get_run: a full RunView reply without params fails its outputSchema, a brief step-form run passes without it', async () => {
  const { h, call } = await setup();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])]));
  const { structured: { run } } = await call('start_run', { protocolId: p.id });
  const schema = toolSchema('get_run');
  const full = { run };
  assert.deepEqual(validate(schema, full), []);
  const { params: _p, ...noParams } = run;
  assert.notDeepEqual(validate(schema, { run: noParams }), [], 'phases without params is neither branch');
  const { params: _q, phases: _ph, ...brief } = run;
  const stepForm = (await call('get_run', { runId: run.id, stepId: 'a' })).structured;
  assert.deepEqual(validate(schema, { run: brief, step: stepForm.step }), []);
});
