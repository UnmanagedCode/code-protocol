import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as L from '../src/limits.js';
import { createMcp } from '../src/mcp.js';
import { checkParams, envName, placeholdersIn, substitute } from '../src/params.js';
import { runView } from '../src/views.js';
import { validateProtocol } from '../src/validate.js';
import { CONDUCTOR, HUMAN, WORKER_A, actor, api, cleanup, makeEngine, phase, protocolBody, refused, startServer, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);
const W = actor(WORKER_A);

const TICKET = { id: 'ticket-id', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' };
const withParams = (params, phases, extra = {}) => ({ name: 'P', params, phases, ...extra });
const cmd = (id, shell, extra = {}) => step(id, 'command', { command: { shell }, ...extra });
// The error [code, path] pairs a body is refused with against `protocols`.
function errorsOf(body, protocols = new Map(), selfId = null) {
  try { validateProtocol(body, { protocols, selfId }); } catch (e) { assert.equal(e.code, 'DEFINITION_INVALID'); return e.details.errors.map((x) => [x.code, x.path]); }
  return [];
}
const one = (...steps) => [phase('one', steps)];

// ---- declaration ----

test('a malformed param declaration is refused with its code at params[i].<field>', () => {
  const base = { id: 'a', label: 'A', pattern: '.*' };
  const bad = (patch) => errorsOf(withParams([{ ...base, ...patch }], one(step('s'))));
  assert.deepEqual(bad({ id: 'Bad Id' }), [['FIELD_INVALID', 'params[0].id']]);
  assert.deepEqual(bad({ label: '' }), [['FIELD_INVALID', 'params[0].label']]);
  assert.deepEqual(bad({ label: undefined }), [['FIELD_INVALID', 'params[0].label']]);
  assert.deepEqual(bad({ pattern: undefined }), [['FIELD_INVALID', 'params[0].pattern']]);
  assert.deepEqual(bad({ pattern: '' }), [['FIELD_INVALID', 'params[0].pattern']]);
  assert.deepEqual(bad({ pattern: 'x'.repeat(L.PARAM_PATTERN_MAX_CHARS + 1) }), [['FIELD_INVALID', 'params[0].pattern']]);
  assert.deepEqual(bad({ pattern: '(' }), [['FIELD_INVALID', 'params[0].pattern']]);
  assert.deepEqual(bad({ pattern: 'a)|(b' }), [['FIELD_INVALID', 'params[0].pattern']], 'unbalanced input must not escape the full-match wrapper');
  assert.deepEqual(bad({ extra: 1 }), [['FIELD_INVALID', 'params[0].extra']]);
  assert.deepEqual(errorsOf(withParams([base, base], one(step('s')))), [['DUPLICATE_ID', 'params[1].id']]);
  const many = Array.from({ length: L.PARAMS_MAX + 1 }, (_, i) => ({ ...base, id: `p${i}` }));
  assert.deepEqual(errorsOf(withParams(many, one(step('s')))), [['FIELD_INVALID', 'params']]);
  assert.deepEqual(errorsOf(withParams('nope', one(step('s')))), [['FIELD_INVALID', 'params']]);
});

test('the invalid-regex message carries the SyntaxError text', () => {
  assert.throws(() => validateProtocol(withParams([{ id: 'a', label: 'A', pattern: '(' }], one(step('s'))), { protocols: new Map() }),
    (e) => /params\[0\]\.pattern/.test(e.message) && /Invalid regular expression/i.test(e.details.errors[0].message));
});

test('the stored form defaults params to [] and subprotocol step params to {}; given params are stored as given', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody(one(step('x'))));
  assert.deepEqual(child.params, []);
  const parent = await h.engine.createProtocol(protocolBody(one(step('s', 'subprotocol', { protocolId: child.id }))));
  assert.deepEqual(parent.phases[0].steps[0].params, {});
  const withP = await h.engine.createProtocol(withParams([TICKET], one(step('f'))));
  assert.deepEqual(withP.params, [TICKET]);
  const mapped = await h.engine.createProtocol(withParams([TICKET], one(step('s', 'subprotocol', { protocolId: withP.id, params: { 'ticket-id': '{{ticket-id}}' } }))));
  assert.deepEqual(mapped.phases[0].steps[0].params, { 'ticket-id': '{{ticket-id}}' });
});

// ---- placeholders ----

test('every template field is checked for undeclared placeholders, at its own path', () => {
  const dec = (extra) => step('d', 'decision', { decision: { question: 'q', decider: 'worker', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], ...extra } });
  const cases = [
    [[{ ...phase('one', [step('s')]), title: 'T {{x}}' }], 'phases[0].title'],
    [one(step('s', 'freeform', { title: 'T {{x}}' })), 'phases[0].steps[0].title'],
    [one(step('s', 'freeform', { dod: 'D {{x}}' })), 'phases[0].steps[0].dod'],
    [one(step('s', 'checklist', { items: [{ id: 'i', text: 'I {{x}}' }] })), 'phases[0].steps[0].items[0].text'],
    [one(dec({ question: 'Q {{x}}' })), 'phases[0].steps[0].decision.question'],
    [one(dec({ options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B {{x}}' }] })), 'phases[0].steps[0].decision.options[1].label'],
  ];
  for (const [phases, p] of cases) assert.deepEqual(errorsOf(withParams([TICKET], phases)), [['PARAM_UNDECLARED', p]], p);
  assert.deepEqual(errorsOf(withParams([TICKET], one(step('s', 'freeform', { title: 'Fix {{ticket-id}}' })))), [], 'a declared placeholder is accepted');
});

test('only exactly {{<slug>}} is a placeholder, and only the template fields are checked', () => {
  const ok = withParams([], one(step('s', 'freeform', { title: '{{ x }} {{X}} {{.State}} {{}} {x}', dod: '{{a b}}' })), { description: 'about {{nothing}}' });
  ok.phases[0].description = 'phase {{nothing}}';
  assert.deepEqual(errorsOf(ok), []);
  assert.deepEqual(placeholdersIn('{{a}} {{ a }} {{B}} {{a-1}}'), ['a', 'a-1']);
});

test('a placeholder in command.shell is refused with PARAM_IN_SHELL naming the env form, declared or not', () => {
  const e = (body) => { try { validateProtocol(body, { protocols: new Map() }); } catch (x) { return x.details.errors; } return []; };
  const declared = e(withParams([TICKET], one(cmd('c', 'echo {{ticket-id}}'))));
  assert.deepEqual(declared.map((x) => [x.code, x.path]), [['PARAM_IN_SHELL', 'phases[0].steps[0].command.shell']]);
  assert.ok(declared[0].message.includes('"$CP_PARAM_TICKET_ID"'), declared[0].message);
  assert.deepEqual(e(withParams([], one(cmd('c', 'echo {{nope}}')))).map((x) => x.code), ['PARAM_IN_SHELL']);
});

test('step params on a non-subprotocol step is TYPE_FIELD_MISMATCH', () => {
  assert.deepEqual(errorsOf(withParams([], one(step('s', 'freeform', { params: { a: 'b' } })))), [['TYPE_FIELD_MISMATCH', 'phases[0].steps[0].params']]);
});

test('placeholders are substituted in one pass: values are never re-expanded and replacement patterns stay literal', () => {
  assert.equal(substitute('a {{x}} b {{y}} {{z}}', { x: '{{y}}', y: "$& $1 $'" }), "a {{y}} b $& $1 $' {{z}}");
  assert.equal(substitute('{{constructor}}', {}), '{{constructor}}');
});

// ---- sub-protocol mapping ----

test('a sub-protocol mapping is checked against a known child: keys, completeness and literal values', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(withParams([TICKET, { id: 'env', label: 'Env', pattern: 'prod|dev' }], one(step('x'))));
  const sub = (params) => withParams([{ id: 'mine', label: 'M', pattern: '.*' }], one(step('s', 'subprotocol', { protocolId: child.id, params })));
  const refusal = async (params) => (await refused(h.engine.createProtocol(sub(params)), 'DEFINITION_INVALID')).details.errors.map((x) => [x.code, x.path]);
  const P = 'phases[0].steps[0].params';
  assert.deepEqual(await refusal({ 'ticket-id': 'AB-1', env: 'dev', extra: 'x' }), [['SUBPROTOCOL_PARAM_INVALID', `${P}.extra`]]);
  assert.deepEqual(await refusal({ 'ticket-id': 'AB-1' }), [['SUBPROTOCOL_PARAM_INVALID', P]]);
  assert.deepEqual(await refusal({ 'ticket-id': 'nope', env: 'dev' }), [['SUBPROTOCOL_PARAM_INVALID', `${P}.ticket-id`]]);
  assert.deepEqual(await refusal({ 'ticket-id': '{{nope}}', env: 'dev' }), [['PARAM_UNDECLARED', `${P}.ticket-id`]]);
  await h.engine.createProtocol(sub({ 'ticket-id': '{{mine}}', env: 'prod' })); // templated values are checked at run start
});

// ---- starting a run ----

async function ticketProtocol(h, extra = {}) {
  return h.engine.createProtocol(withParams([TICKET], one(step('s', 'freeform', { title: 'Fix {{ticket-id}}' })), extra));
}

test('start_run refuses bad params with INVALID_ARGUMENT {param, reason[, pattern]} over MCP and HTTP, and creates no run', async () => {
  const h = await makeEngine();
  const srv = await startServer(h);
  const mcp = createMcp(h.engine);
  const p = await ticketProtocol(h);
  const bad = [
    [undefined, 'missing', 'ticket-id'],
    [{}, 'missing', 'ticket-id'],
    [{ 'ticket-id': 'AB-1', other: 'x' }, 'undeclared', 'other'],
    [{ 'ticket-id': 5 }, 'invalid', 'ticket-id'],
    [{ 'ticket-id': `AB-${'1'.repeat(L.PARAM_VALUE_MAX_CHARS)}` }, 'invalid', 'ticket-id'],
    [{ 'ticket-id': 'AB-1\0' }, 'invalid', 'ticket-id'],
    [{ 'ticket-id': 'nope' }, 'mismatch', 'ticket-id'],
    ['AB-1', 'invalid', undefined],
    [['AB-1'], 'invalid', undefined],
  ];
  for (const [params, reason, param] of bad) {
    const m = await mcp.handle({ tool: 'start_run', arguments: { protocolId: p.id, params }, caller: CONDUCTOR, format: 'json' });
    assert.equal(m.body.code, 'INVALID_ARGUMENT', JSON.stringify(params));
    assert.equal(m.body.details.reason, reason);
    assert.equal(m.body.details.param, param);
    if (reason === 'mismatch') assert.equal(m.body.details.pattern, TICKET.pattern);
    const r = await api(srv.url, 'POST', '/api/runs', { protocolId: p.id, params });
    assert.equal(r.status, 400);
    assert.deepEqual([r.json.code, r.json.details.reason], ['INVALID_ARGUMENT', reason]);
  }
  assert.deepEqual(h.engine.listRuns('all'), []);
});

test('a param value must match its whole pattern, not a prefix or alternative branch', () => {
  const decls = [{ id: 'a', label: 'A', pattern: 'a|b' }];
  assert.throws(() => checkParams(decls, { a: 'ab' }), (e) => e.details.reason === 'mismatch');
  assert.deepEqual(checkParams(decls, { a: 'b' }), { a: 'b' });
});

test('run.params holds the declared ids in declaration order, and RunView.params takes labels from the snapshot', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(withParams([TICKET, { id: 'env', label: 'Environment', pattern: 'prod|dev' }], one(step('s'))));
  const runId = await h.engine.startRun({ protocolId: p.id, params: { env: 'dev', 'ticket-id': 'AB-7' } }, C);
  assert.deepEqual(Object.entries(h.engine.getRun(runId).params), [['ticket-id', 'AB-7'], ['env', 'dev']]);
  // Editing the protocol afterwards does not change the run's labels.
  await h.engine.updateProtocol(p.id, { ...withParams([{ ...TICKET, label: 'Renamed' }, { id: 'env', label: 'E', pattern: 'prod|dev' }], one(step('s'))), revision: 1 });
  assert.deepEqual(runView(h.engine, h.engine.getRun(runId)).params, [{ id: 'ticket-id', label: 'Ticket', value: 'AB-7' }, { id: 'env', label: 'Environment', value: 'dev' }]);
});

test('PATCH /api/runs/:id refuses params and leaves them unchanged', async () => {
  const h = await makeEngine();
  const srv = await startServer(h);
  const p = await ticketProtocol(h);
  const runId = await h.engine.startRun({ protocolId: p.id, params: { 'ticket-id': 'AB-1' } }, C);
  const r = await api(srv.url, 'PATCH', `/api/runs/${runId}`, { params: { 'ticket-id': 'ZZ-9' } });
  assert.deepEqual([r.status, r.json.code], [400, 'INVALID_ARGUMENT']);
  assert.deepEqual(h.engine.getRun(runId).params, { 'ticket-id': 'AB-1' });
});

// ---- display substitution ----

const DEC_PROTOCOL = () => withParams([TICKET], [
  phase('one', [
    step('d', 'decision', { title: 'Decide {{ticket-id}}', decision: { question: 'Ship {{ticket-id}}?', decider: 'worker', options: [{ id: 'yes', label: 'Yes for {{ticket-id}}' }, { id: 'no', label: 'No' }] } }),
    step('c', 'checklist', { title: 'List {{ticket-id}}', dod: 'Done {{ticket-id}}', items: [{ id: 'i', text: 'Item {{ticket-id}}' }] }),
    step('skipme', 'freeform', { when: { step: 'd', options: ['no'] } }),
  ]),
  { ...phase('two', [step('t')]), title: 'Phase {{ticket-id}}' },
]);

test('views substitute param values in titles, dod, items, decision text, phase titles and condition labels; every surface agrees', async () => {
  const h = await makeEngine();
  const srv = await startServer(h);
  const mcp = createMcp(h.engine);
  const p = await h.engine.createProtocol(DEC_PROTOCOL());
  const runId = await h.engine.startRun({ protocolId: p.id, params: { 'ticket-id': 'AB-1' } }, C);
  await h.engine.submitProof(runId, 'd', { option: 'yes', proof: 'because' }, W);
  await h.engine.reviewProof(runId, 'd', { verdict: 'accept' }, C);
  const asJson = (await mcp.handle({ tool: 'get_run', arguments: { runId }, caller: CONDUCTOR, format: 'json' })).body.structured.run;
  const asHttp = (await api(srv.url, 'GET', `/api/runs/${runId}`)).json.run;
  const get = (v, id) => v.phases.flatMap((ph) => ph.steps).find((s) => s.id === id);
  for (const v of [asJson, asHttp]) {
    assert.equal(get(v, 'd').title, 'Decide AB-1');
    assert.equal(get(v, 'd').decision.question, 'Ship AB-1?');
    assert.deepEqual(get(v, 'd').decision.options.map((o) => o.label), ['Yes for AB-1', 'No']);
    assert.equal(get(v, 'c').title, 'List AB-1');
    assert.equal(get(v, 'c').dod, 'Done AB-1');
    assert.equal(get(v, 'c').items[0].text, 'Item AB-1');
    assert.equal(v.phases[1].title, 'Phase AB-1');
    assert.deepEqual([get(v, 'skipme').condition.decisionTitle, get(v, 'skipme').condition.optionLabel], ['Decide AB-1', 'Yes for AB-1']);
  }
  const text = (await mcp.handle({ tool: 'get_run', arguments: { runId }, caller: CONDUCTOR })).body.text;
  assert.match(text, /List AB-1 \(checklist\)/);
  assert.match(text, /## Phase AB-1/);
  assert.match(text, /params: ticket-id="AB-1"/);
  assert.match(text, /not applicable: Decide AB-1 chose Yes for AB-1/);
});

test('definitions stay raw: describe_protocol, GET /api/runs/:id definition, the run file snapshot and check.command', async () => {
  const h = await makeEngine();
  const srv = await startServer(h);
  const mcp = createMcp(h.engine);
  const p = await h.engine.createProtocol(withParams([TICKET], one(step('s', 'freeform', { title: 'Fix {{ticket-id}}' }), cmd('c', 'echo "$CP_PARAM_TICKET_ID"', { title: 'Check {{ticket-id}}' }))));
  const runId = await h.engine.startRun({ protocolId: p.id, project: 'demo', params: { 'ticket-id': 'AB-1' } }, C);
  const described = (await mcp.handle({ tool: 'describe_protocol', arguments: { protocolId: p.id }, caller: CONDUCTOR, format: 'json' })).body.structured.protocol;
  assert.equal(described.phases[0].steps[0].title, 'Fix {{ticket-id}}');
  const full = (await api(srv.url, 'GET', `/api/runs/${runId}`)).json.run;
  assert.equal(full.definition.phases[0].steps[0].title, 'Fix {{ticket-id}}');
  assert.equal(full.phases[0].steps[0].title, 'Fix AB-1');
  const onDisk = JSON.parse(fs.readFileSync(path.join(h.dataDir, 'runs', `${runId}.json`), 'utf8'));
  assert.equal(onDisk.definitions[p.id].phases[0].steps[0].title, 'Fix {{ticket-id}}');
  await h.engine.runCheck(runId, 'c', W);
  assert.equal(stepOf(h, runId, 'c').check.command, 'echo "$CP_PARAM_TICKET_ID"');
});

test('a stored run whose definition has a placeholder with no such param renders it raw', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(protocolBody(one(step('s', 'freeform', { title: 'Plain' }))));
  const runId = await h.engine.startRun({ protocolId: p.id }, C);
  h.engine.getRun(runId).definition.phases[0].steps[0].title = 'Legacy {{x}}';
  assert.equal(runView(h.engine, h.engine.getRun(runId)).phases[0].steps[0].title, 'Legacy {{x}}');
});

test('a param value that looks like a placeholder or replacement pattern renders literally in the run view', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(withParams([{ id: 'a', label: 'A', pattern: '.*' }, { id: 'b', label: 'B', pattern: '.*' }], one(step('s', 'freeform', { title: '{{a}}|{{b}}' }))));
  const runId = await h.engine.startRun({ protocolId: p.id, params: { a: '{{b}}', b: '$& $1' } }, C);
  assert.equal(runView(h.engine, h.engine.getRun(runId)).phases[0].steps[0].title, '{{b}}|$& $1');
});

test('the conductor message of a human sign-off and a decision embeds the substituted titles', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(withParams([TICKET], one(
    step('ok', 'human', { title: 'Approve {{ticket-id}}' }),
    step('d', 'decision', { title: 'Pick', decision: { question: 'q', decider: 'human', options: [{ id: 'a', label: 'Go {{ticket-id}}' }, { id: 'b', label: 'Stop' }] } }),
  )));
  const runId = await h.engine.startRun({ protocolId: p.id, params: { 'ticket-id': 'AB-1' } }, C);
  await h.engine.humanSignoff(runId, 'ok', { proof: 'fine' }, HUMAN);
  await h.engine.humanSignoff(runId, 'd', { proof: 'fine', option: 'a' }, HUMAN);
  await h.notifier.idle();
  const texts = h.cc.prompts().map((r) => r.body.text);
  assert.match(texts[0], /"Approve AB-1"/);
  assert.match(texts[1], /"Go AB-1"/);
});

// ---- command checks: env only ----

const HOSTILE = '$(touch pwned); `id`; \'"; echo {{other}}';
const hostileProtocol = (shell) => withParams([{ id: 'x', label: 'X', pattern: '.*' }, { id: 'other', label: 'O', pattern: '.*' }], one(cmd('c', shell)));

test('the exec body carries the params only as env; the shell is the definition\'s, byte for byte', async () => {
  const h = await makeEngine();
  const shell = 'printf %s "$CP_PARAM_X"';
  const p = await h.engine.createProtocol(hostileProtocol(shell));
  const runId = await h.engine.startRun({ protocolId: p.id, project: 'demo', params: { x: HOSTILE, other: 'o' } }, C);
  await h.engine.runCheck(runId, 'c', W);
  const body = h.cc.execs()[0].body;
  assert.equal(body.shell, shell);
  assert.deepEqual(body.env, { CP_PARAM_X: HOSTILE, CP_PARAM_OTHER: 'o' });
  assert.equal(JSON.stringify({ ...body, env: undefined }).includes('pwned'), false, 'the value appears only under env');
});

test('real shell: a hostile value reaches the command as data and runs nothing', async () => {
  const h = await makeEngine();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-shell-'));
  try {
    h.cc.setExec((body) => {
      const r = spawnSync('sh', ['-c', body.shell], { cwd: dir, env: { ...process.env, ...body.env }, encoding: 'utf8' });
      return { status: 200, json: { exitCode: r.status, stdout: r.stdout, stderr: r.stderr, encoding: 'utf8', durationMs: 1 } };
    });
    const p = await h.engine.createProtocol(hostileProtocol('printf %s "$CP_PARAM_X" > out'));
    const runId = await h.engine.startRun({ protocolId: p.id, project: 'demo', params: { x: HOSTILE, other: 'o' } }, C);
    await h.engine.runCheck(runId, 'c', W);
    assert.equal(stepOf(h, runId, 'c').check.status, 'passed');
    assert.equal(fs.readFileSync(path.join(dir, 'out'), 'utf8'), HOSTILE);
    assert.equal(fs.existsSync(path.join(dir, 'pwned')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('envName is injective over slugs and always a valid POSIX env name', () => {
  const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/; // cc src/systems/execWrap.ts
  const ids = ['a', 'ticket-id', 'ticket-ids', '0-1', '1', 'a-b-c', 'a-b', 'ab'];
  const names = ids.map(envName);
  for (const n of names) assert.match(n, ENV_NAME_RE);
  assert.equal(new Set(names).size, ids.length);
  assert.equal(envName('ticket-id'), 'CP_PARAM_TICKET_ID');
});

// ---- sub-protocols ----

test('the whole tree is checked at start: a failing templated mapping refuses start_run with via, and creates nothing', async () => {
  const h = await makeEngine();
  const grand = await h.engine.createProtocol(withParams([{ id: 'n', label: 'N', pattern: '[0-9]+' }], one(step('g'))));
  const mid = await h.engine.createProtocol(withParams([{ id: 'k', label: 'K', pattern: '.*' }], one(step('s2', 'subprotocol', { protocolId: grand.id, params: { n: '{{k}}' } }))));
  const root = await h.engine.createProtocol(withParams([{ id: 'v', label: 'V', pattern: '.*' }], one(step('s1', 'subprotocol', { protocolId: mid.id, params: { k: '{{v}}' } }))));
  const e = await refused(h.engine.startRun({ protocolId: root.id, params: { v: 'abc' } }, C), 'INVALID_ARGUMENT');
  assert.deepEqual(e.details.via, ['s1', 's2']);
  assert.deepEqual([e.details.param, e.details.reason], ['n', 'mismatch']);
  assert.deepEqual(h.engine.listRuns('all'), []);
  const ok = await h.engine.startRun({ protocolId: root.id, params: { v: '42' } }, C);
  await h.engine.startStep(ok, 's1', W);
  const midRun = h.engine.getRun(stepOf(h, ok, 's1').childRunId);
  assert.deepEqual(midRun.params, { k: '42' });
  await h.engine.startStep(midRun.id, 's2', W);
  assert.deepEqual(h.engine.getRun(stepOf(h, midRun.id, 's2').childRunId).params, { n: '42' });
  const e1 = await refused(h.engine.startRun({ protocolId: mid.id, params: { k: 'x' } }, C), 'INVALID_ARGUMENT');
  assert.deepEqual(e1.details.via, ['s2']);
});

test('start_step re-checks the mapping against the snapshot and creates no child run when it no longer fits', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(withParams([{ id: 'n', label: 'N', pattern: '[0-9]+' }], one(step('g'))));
  const root = await h.engine.createProtocol(withParams([{ id: 'v', label: 'V', pattern: '.*' }], one(step('s', 'subprotocol', { protocolId: child.id, params: { n: '{{v}}' } }))));
  const runId = await h.engine.startRun({ protocolId: root.id, params: { v: '1' } }, C);
  h.engine.getRun(runId).params.v = 'oops'; // hand-edited stored state
  const e = await refused(h.engine.startStep(runId, 's', W), 'INVALID_ARGUMENT');
  assert.deepEqual(e.details.via, ['s']);
  assert.equal(stepOf(h, runId, 's').childRunId, null);
  assert.equal(h.engine.listRuns('all').length, 1);
});

test('the tree check covers a conditional sub-protocol step on a branch not yet taken', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(withParams([{ id: 'n', label: 'N', pattern: '[0-9]+' }], one(step('g'))));
  const root = await h.engine.createProtocol(withParams([{ id: 'v', label: 'V', pattern: '.*' }], [phase('one', [
    step('d', 'decision', { decision: { question: 'q', decider: 'worker', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] } }),
    step('s', 'subprotocol', { protocolId: child.id, params: { n: '{{v}}' }, when: { step: 'd', options: ['b'] } }),
  ])]));
  const e = await refused(h.engine.startRun({ protocolId: root.id, params: { v: 'abc' } }, C), 'INVALID_ARGUMENT');
  assert.deepEqual(e.details.via, ['s']);
  assert.deepEqual(h.engine.listRuns('all'), []);
  await h.engine.startRun({ protocolId: root.id, params: { v: '5' } }, C);
});

test('a diamond (two paths to one child) is checked and refused with the failing chain, and the shared child is walked once', async () => {
  const h = await makeEngine();
  const leaf = await h.engine.createProtocol(withParams([{ id: 'n', label: 'N', pattern: '[0-9]+' }], one(step('g'))));
  const via = (name) => h.engine.createProtocol(withParams([{ id: 'k', label: 'K', pattern: '.*' }], one(step(`to-${name}`, 'subprotocol', { protocolId: leaf.id, params: { n: '{{k}}' } })), { name }));
  const [left, right] = [await via('left'), await via('right')];
  const root = await h.engine.createProtocol(withParams([{ id: 'v', label: 'V', pattern: '.*' }], one(
    step('l', 'subprotocol', { protocolId: left.id, params: { k: '{{v}}' } }),
    step('r', 'subprotocol', { protocolId: right.id, params: { k: '{{v}}' } }),
  )));
  const e = await refused(h.engine.startRun({ protocolId: root.id, params: { v: 'x' } }, C), 'INVALID_ARGUMENT');
  assert.deepEqual(e.details.via, ['l', 'to-left']);
  assert.deepEqual(h.engine.listRuns('all'), []);
  const runId = await h.engine.startRun({ protocolId: root.id, params: { v: '9' } }, C);
  const { checkParamTree } = await import('../src/params.js');
  // Count how often the shared leaf's phases are walked: a second path must hit the memo and return early.
  const defs = h.engine.getRun(runId).definitions;
  let leafWalks = 0;
  const counted = new Proxy(defs, {
    get: (t, k) => (k === leaf.id ? new Proxy(t[k], { get: (d, f) => { if (f === 'phases') leafWalks++; return d[f]; } }) : t[k]),
  });
  const seen = new Set();
  checkParamTree(counted, root.id, { v: '9' }, [], seen);
  assert.equal(leafWalks, 1, 'the shared leaf is walked once, not once per path');
  assert.equal(seen.size, 4, 'root, left, right and the leaf are all walked: both siblings are visited');
  // The second sibling alone is the invalid one: it is still refused.
  const root2 = await h.engine.createProtocol(withParams([], one(
    step('l', 'subprotocol', { protocolId: left.id, params: { k: '1' } }),
    step('r', 'subprotocol', { protocolId: right.id, params: { k: 'x' } }),
  ), { name: 'second-bad' }));
  const e2 = await refused(h.engine.startRun({ protocolId: root2.id }, C), 'INVALID_ARGUMENT');
  assert.deepEqual(e2.details.via, ['r', 'to-right']);
});
