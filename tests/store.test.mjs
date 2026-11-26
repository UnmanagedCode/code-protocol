import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createStore } from '../src/store.js';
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
