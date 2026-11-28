import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from '../src/store.js';
import { runView } from '../src/views.js';
import { dataDirFromEnv } from '../src/wire.js';
import { CONDUCTOR, HUMAN, actor, cleanup, fakeCc, freshDataDir, makeEngine, phase, protocolBody, refused, startRunOf, step } from './_helpers.mjs';

afterEach(cleanup);
const C = actor(CONDUCTOR);

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

test('runs, protocols and the outbox survive an engine restart from the same data dir', async () => {
  const dataDir = await freshDataDir();
  const cc = await fakeCc();
  cc.setSendPrompt(() => ({ status: 502, json: { error: 'down' } }));
  const h1 = await makeEngine({ dataDir, cc });
  const { runId, protocolId } = await startRunOf(h1, [phase('one', [step('a'), step('ok', 'human')])]);
  await h1.engine.submitProof(runId, 'a', { proof: 'persisted proof', accept: true }, C);
  await h1.engine.humanSignoff(runId, 'ok', { proof: 'fine' }, HUMAN);
  await h1.notifier.idle();
  const h2 = await makeEngine({ dataDir, cc });
  assert.deepEqual(h2.engine.getProtocol(protocolId), h1.engine.getProtocol(protocolId));
  assert.deepEqual(h2.engine.getRun(runId), h1.engine.getRun(runId));
  assert.equal(h2.engine.getRun(runId).steps.a.signoff.proof, 'persisted proof');
  assert.equal(h2.store.outbox().length, 1);
});

test('every file the plugin writes lies under the data dir, and no temp file is left behind', async () => {
  const dataDir = await freshDataDir();
  const h = await makeEngine({ dataDir });
  const { runId, protocolId } = await startRunOf(h, [phase('one', [step('ok', 'human')])]);
  await h.engine.humanSignoff(runId, 'ok', { proof: 'fine' }, HUMAN);
  await h.notifier.idle();
  const rel = walk(dataDir).map((f) => path.relative(dataDir, f)).sort();
  assert.deepEqual(rel, ['outbox.json', `protocols/${protocolId}.json`, `runs/${runId}.json`]);
  const mode = fs.statSync(dataDir).mode & 0o777;
  assert.equal(mode & 0o077, 0, 'the data dir is private to the user');
});

test('the store refuses to start without a data dir', () => {
  assert.throws(() => dataDirFromEnv({}), /CONDUCTOR_PLUGIN_DATA_DIR is not set/);
  assert.throws(() => createStore({}), /absolute data dir/);
  assert.throws(() => createStore({ dataDir: 'relative/dir' }), /absolute data dir/);
});

test('a corrupt record file fails load naming the file', async () => {
  const dataDir = await freshDataDir();
  const h = await makeEngine({ dataDir });
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])]));
  const file = path.join(dataDir, 'protocols', `${p.id}.json`);
  fs.writeFileSync(file, '{ not json');
  const store = createStore({ dataDir });
  assert.throws(() => store.load(), (e) => e.message.includes(file));
});

test('PUT with a stale revision is REVISION_CONFLICT and changes nothing', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('a')])]));
  const updated = await h.engine.updateProtocol(p.id, { revision: 1, name: 'v2', phases: [phase('one', [step('a')])] });
  assert.equal(updated.revision, 2);
  const e = await refused(h.engine.updateProtocol(p.id, { revision: 1, name: 'stale', phases: [phase('one', [step('a')])] }), 'REVISION_CONFLICT');
  assert.equal(e.details.revision, 2);
  assert.equal(h.engine.getProtocol(p.id).name, 'v2');
});

test('deleting a protocol used as a sub-protocol is PROTOCOL_IN_USE; an unused one is deleted', async () => {
  const h = await makeEngine();
  const child = await h.engine.createProtocol(protocolBody([phase('x', [step('inner')])], 'Child'));
  const parent = await h.engine.createProtocol(protocolBody([phase('one', [step('s', 'subprotocol', { protocolId: child.id })])], 'Parent'));
  const e = await refused(h.engine.deleteProtocol(child.id), 'PROTOCOL_IN_USE');
  assert.deepEqual(e.details.usedBy, [parent.id]);
  await h.engine.deleteProtocol(parent.id);
  await h.engine.deleteProtocol(child.id);
  assert.equal(h.engine.listProtocols().length, 0);
  await refused(h.engine.deleteProtocol(child.id), 'PROTOCOL_UNKNOWN');
});

test('a record id that is not a server-generated id is unknown, never a path', async () => {
  const h = await makeEngine();
  await refused(h.engine.updateProtocol('../../etc/passwd', { revision: 1 }), 'PROTOCOL_UNKNOWN');
  assert.throws(() => h.engine.getRun('../x'), (e) => e.code === 'RUN_UNKNOWN');
});

test('a protocol and run stored before decisions and conditions existed load, view and complete as they are; loading only adds the run-parameter fields', async () => {
  const dataDir = await freshDataDir();
  const at = '2026-01-01T00:00:00.000Z';
  const phases = [{ id: 'one', title: 'One', description: '', steps: [
    { id: 'a', title: 'A', dod: '', type: 'freeform', dependsOn: [], artifactsRequired: false },
    { id: 'b', title: 'B', dod: '', type: 'freeform', dependsOn: ['a'], artifactsRequired: false },
  ] }];
  const protocol = { id: 'p-0123456789', name: 'Old', description: '', phases, revision: 1, createdAt: at, updatedAt: at };
  const blank = () => ({ status: 'open', submission: null, signoff: null, lastCleared: null, trail: [] });
  const run = {
    id: 'r-0123456789', title: 'Old run', protocolId: protocol.id, protocolName: 'Old',
    definition: { revision: 1, phases }, definitions: { [protocol.id]: { name: 'Old', revision: 1, phases } },
    status: 'active', completedAt: null, conductorSessionId: CONDUCTOR.sessionId, project: 'demo', worktree: null, parent: null,
    createdAt: at, createdBy: { kind: 'conductor', sessionId: CONDUCTOR.sessionId }, steps: { a: blank(), b: blank() },
  };
  const pFile = path.join(dataDir, 'protocols', `${protocol.id}.json`);
  const rFile = path.join(dataDir, 'runs', `${run.id}.json`);
  fs.mkdirSync(path.dirname(pFile), { recursive: true });
  fs.mkdirSync(path.dirname(rFile), { recursive: true });
  fs.writeFileSync(pFile, JSON.stringify(protocol, null, 2));
  fs.writeFileSync(rFile, JSON.stringify(run, null, 2));

  const h = await makeEngine({ dataDir });
  const migrated = { ...protocol, params: [] };
  assert.deepEqual(JSON.parse(fs.readFileSync(pFile, 'utf8')), migrated, 'the protocol file gained only params');
  assert.deepEqual(JSON.parse(fs.readFileSync(rFile, 'utf8')), { ...run, params: {}, definitions: { [protocol.id]: { ...run.definitions[protocol.id], params: [] } } }, 'the run file gained only params');
  const v = runView(h.engine, h.engine.getRun(run.id));
  assert.deepEqual(v.phases[0].steps.map((s) => [s.status, s.when, s.condition]), [['open', null, null], ['open', null, null]]);
  assert.deepEqual([v.phases[0].when, v.phases[0].condition], [null, null]);
  assert.deepEqual(v.progress, { steps: 2, stepsDone: 0, stepsSkipped: 0, phases: 1, phasesComplete: 0, phasesSkipped: 0 });
  await h.engine.submitProof(run.id, 'a', { proof: 'a', accept: true }, C);
  await h.engine.submitProof(run.id, 'b', { proof: 'b', accept: true }, C);
  assert.equal(h.engine.getRun(run.id).status, 'done');
  assert.equal('option' in h.engine.getRun(run.id).steps.a.signoff, false, 'non-decision submissions carry no option');
  assert.deepEqual(h.engine.getProtocol(protocol.id), migrated);
});

test('the run-parameter migration fills legacy protocols and runs once, rewrites a second load nothing, and legacy sub-protocols and checks still work', async () => {
  const dataDir = await freshDataDir();
  const at = '2026-01-01T00:00:00.000Z';
  const childPhases = [{ id: 'x', title: 'X', description: '', steps: [{ id: 'k', title: 'K', dod: '', type: 'command', dependsOn: [], artifactsRequired: false, command: { shell: 'true', project: null, worktree: null, timeoutMs: null } }] }];
  const parentPhases = [{ id: 'one', title: 'One', description: '', steps: [{ id: 's', title: 'S', dod: '', type: 'subprotocol', dependsOn: [], artifactsRequired: false, protocolId: 'p-1111111111' }] }];
  const rec = (id, name, phases) => ({ id, name, description: '', phases, revision: 1, createdAt: at, updatedAt: at });
  const child = rec('p-1111111111', 'Child', childPhases);
  const parent = rec('p-2222222222', 'Parent', parentPhases);
  const blank = (extra = {}) => ({ status: 'open', submission: null, signoff: null, lastCleared: null, trail: [], ...extra });
  const defs = { [parent.id]: { name: 'Parent', revision: 1, phases: parentPhases }, [child.id]: { name: 'Child', revision: 1, phases: childPhases } };
  const run = {
    id: 'r-0123456789', title: 'Old', protocolId: parent.id, protocolName: 'Parent', definition: { revision: 1, phases: parentPhases }, definitions: defs,
    status: 'active', completedAt: null, conductorSessionId: CONDUCTOR.sessionId, project: 'demo', worktree: null, parent: null,
    createdAt: at, createdBy: { kind: 'conductor', sessionId: CONDUCTOR.sessionId }, steps: { s: blank({ childRunId: null }) },
  };
  fs.mkdirSync(path.join(dataDir, 'protocols'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'runs'), { recursive: true });
  for (const p of [child, parent]) fs.writeFileSync(path.join(dataDir, 'protocols', `${p.id}.json`), JSON.stringify(p));
  fs.writeFileSync(path.join(dataDir, 'runs', `${run.id}.json`), JSON.stringify(run));

  const h = await makeEngine({ dataDir });
  const files = () => Object.fromEntries(walk(dataDir).filter((f) => f.endsWith('.json')).map((f) => [f, fs.readFileSync(f, 'utf8')]));
  const after = files();
  const storedRun = JSON.parse(after[path.join(dataDir, 'runs', `${run.id}.json`)]);
  assert.deepEqual(storedRun.params, {});
  assert.deepEqual(storedRun.definitions[parent.id].params, []);
  assert.deepEqual(storedRun.definitions[parent.id].phases[0].steps[0].params, {});
  assert.deepEqual(storedRun.definition.phases[0].steps[0].params, {});
  assert.deepEqual(JSON.parse(after[path.join(dataDir, 'protocols', `${parent.id}.json`)]).phases[0].steps[0].params, {});
  assert.deepEqual(JSON.parse(after[path.join(dataDir, 'protocols', `${child.id}.json`)]).params, []);

  const h2 = await makeEngine({ dataDir });
  assert.deepEqual(files(), after, 'a second load writes nothing new');

  const W = actor({ sessionId: 'w0rker0a', project: 'demo' });
  await h2.engine.startStep(run.id, 's', W);
  const childRun = h2.engine.getRun(h2.engine.getRun(run.id).steps.s.childRunId);
  assert.deepEqual(childRun.params, {});
  await h2.engine.runCheck(childRun.id, 'k', W);
  assert.equal('env' in h2.cc.execs()[0].body, false);
});

test('the run-parameter migration tolerates malformed stored runs: null definitions entries and non-array phases load without throwing', async () => {
  const dataDir = await freshDataDir();
  const at = '2026-01-01T00:00:00.000Z';
  const base = (id) => ({
    id, title: 'Odd', protocolId: 'p-x', protocolName: 'X', definition: { revision: 1, phases: [] }, definitions: {},
    status: 'active', completedAt: null, conductorSessionId: null, project: null, worktree: null, parent: null,
    createdAt: at, createdBy: { kind: 'human', sessionId: null }, steps: {},
  });
  const nullEntry = { ...base('r-aaaaaaaaaa'), definitions: { 'p-x': null } };
  const oddPhases = { ...base('r-bbbbbbbbbb'), definition: { revision: 1, phases: 'nope' }, definitions: { 'p-x': { name: 'X', revision: 1, phases: { not: 'an array' } } } };
  const noDefs = { ...base('r-cccccccccc'), definitions: 'nope', definition: null };
  fs.mkdirSync(path.join(dataDir, 'runs'), { recursive: true });
  for (const r of [nullEntry, oddPhases, noDefs]) fs.writeFileSync(path.join(dataDir, 'runs', `${r.id}.json`), JSON.stringify(r));
  const h = await makeEngine({ dataDir });
  assert.equal(h.store.runs().size, 3, 'the plugin started and loaded every record');
  assert.deepEqual(h.store.getRun('r-aaaaaaaaaa').definitions, { 'p-x': null }, 'a null entry is left as it was');
  assert.deepEqual(h.store.getRun('r-bbbbbbbbbb').definitions['p-x'].params, [], 'the entry still gets its params');
  assert.deepEqual(h.store.getRun('r-cccccccccc').params, {});
});
