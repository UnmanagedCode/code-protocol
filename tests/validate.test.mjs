import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, makeEngine, phase, protocolBody, refused, step } from './_helpers.mjs';

afterEach(cleanup);

// The error codes inside a DEFINITION_INVALID refusal.
async function definitionErrors(h, body, id) {
  const e = await refused(id ? h.engine.updateProtocol(id, body) : h.engine.createProtocol(body), 'DEFINITION_INVALID');
  return e.details.errors.map((x) => x.code);
}

test('a dependency cycle is refused at save with DEPENDENCY_CYCLE naming the cycle', async () => {
  const h = await makeEngine();
  const e = await refused(h.engine.createProtocol(protocolBody([phase('p1', [
    step('a', 'freeform', { dependsOn: ['c'] }), step('b', 'freeform', { dependsOn: ['a'] }), step('c', 'freeform', { dependsOn: ['b'] }),
  ])])), 'DEFINITION_INVALID');
  const cycle = e.details.errors.find((x) => x.code === 'DEPENDENCY_CYCLE');
  assert.ok(cycle, 'a DEPENDENCY_CYCLE error');
  assert.match(cycle.message, /a -> c -> b -> a|b -> a -> c -> b|c -> b -> a -> c/);
  assert.equal(h.engine.listProtocols().length, 0, 'nothing was saved');
});

test('a cross-phase dependency is refused with DEPENDENCY_CROSS_PHASE', async () => {
  const h = await makeEngine();
  const codes = await definitionErrors(h, protocolBody([phase('p1', [step('a')]), phase('p2', [step('b', 'freeform', { dependsOn: ['a'] })])]));
  assert.deepEqual(codes, ['DEPENDENCY_CROSS_PHASE']);
});

test('unknown and self dependencies are refused', async () => {
  const h = await makeEngine();
  const codes = await definitionErrors(h, protocolBody([phase('p1', [step('a', 'freeform', { dependsOn: ['a'] }), step('b', 'freeform', { dependsOn: ['ghost'] })])]));
  assert.deepEqual(codes.sort(), ['DEPENDENCY_SELF', 'DEPENDENCY_UNKNOWN']);
});

test('duplicate phase, step and item ids are refused with DUPLICATE_ID', async () => {
  const h = await makeEngine();
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('a')]), phase('p1', [step('b')])])), ['DUPLICATE_ID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('a')]), phase('p2', [step('a')])])), ['DUPLICATE_ID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('a', 'checklist', { items: [{ id: 'x', text: 'X' }, { id: 'x', text: 'Y' }] })])])), ['DUPLICATE_ID']);
});

test('a type-specific field on the wrong type is refused with TYPE_FIELD_MISMATCH', async () => {
  const h = await makeEngine();
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('a', 'freeform', { command: { shell: 'true' } })])])), ['TYPE_FIELD_MISMATCH']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('a', 'command', { command: { shell: 'true' }, artifactsRequired: true })])])), ['TYPE_FIELD_MISMATCH']);
});

test('quorum requires 1 <= N <= M', async () => {
  const h = await makeEngine();
  for (const quorum of [{ required: 0, of: 2 }, { required: 3, of: 2 }, { required: 1.5, of: 2 }]) {
    assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('q', 'quorum', { quorum })])])), ['FIELD_INVALID'], JSON.stringify(quorum));
  }
  await h.engine.createProtocol(protocolBody([phase('p1', [step('q', 'quorum', { quorum: { required: 2, of: 2 } })])]));
});

test('a checklist needs at least one item', async () => {
  const h = await makeEngine();
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('c', 'checklist', { items: [] })])])), ['FIELD_INVALID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('c', 'checklist')])])), ['FIELD_INVALID']);
});

test('a command needs a non-empty shell and a timeout within bounds', async () => {
  const h = await makeEngine();
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('c', 'command', { command: { shell: '  ' } })])])), ['FIELD_INVALID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('c', 'command', { command: { shell: 'true', timeoutMs: 10 } })])])), ['FIELD_INVALID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('c', 'command', { command: { shell: 'true', timeoutMs: 600001 } })])])), ['FIELD_INVALID']);
  const p = await h.engine.createProtocol(protocolBody([phase('p1', [step('c', 'command', { command: { shell: 'true', timeoutMs: 1000 } })])]));
  assert.equal(p.phases[0].steps[0].command.timeoutMs, 1000);
});

test('an unknown sub-protocol is refused with SUBPROTOCOL_UNKNOWN', async () => {
  const h = await makeEngine();
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('s', 'subprotocol', { protocolId: 'p-0000000000' })])])), ['SUBPROTOCOL_UNKNOWN']);
});

test('a sub-protocol cycle across protocols, including a self-reference, is refused with SUBPROTOCOL_CYCLE', async () => {
  const h = await makeEngine();
  const a = await h.engine.createProtocol(protocolBody([phase('p1', [step('x')])], 'A'));
  const b = await h.engine.createProtocol(protocolBody([phase('p1', [step('sa', 'subprotocol', { protocolId: a.id })])], 'B'));
  // A → B while B → A.
  assert.deepEqual(await definitionErrors(h, { revision: 1, ...protocolBody([phase('p1', [step('sb', 'subprotocol', { protocolId: b.id })])], 'A') }, a.id), ['SUBPROTOCOL_CYCLE']);
  // A → A.
  assert.deepEqual(await definitionErrors(h, { revision: 1, ...protocolBody([phase('p1', [step('self', 'subprotocol', { protocolId: a.id })])], 'A') }, a.id), ['SUBPROTOCOL_CYCLE']);
  assert.equal(h.engine.getProtocol(a.id).revision, 1, 'the refused updates changed nothing');
});
