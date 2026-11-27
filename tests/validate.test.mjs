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

// ---- decisions and conditions ----
const opts = (...ids) => ids.map((id) => ({ id, label: `Option ${id}` }));
const decision = (id, extra = {}, dec = {}) => step(id, 'decision', { decision: { question: 'Which?', decider: 'worker', options: opts('a', 'b'), ...dec }, ...extra });
const when = (s, ...options) => ({ when: { step: s, options } });

test('a decision step needs a question, a known decider and 2..DECISION_OPTIONS_MAX options with unique ids', async () => {
  const { DECISION_OPTIONS_MAX } = await import('../src/limits.js');
  const h = await makeEngine();
  const bad = async (dec) => definitionErrors(h, protocolBody([phase('p1', [decision('d', {}, dec)])]));
  assert.deepEqual(await bad({ options: opts('a') }), ['FIELD_INVALID']);
  assert.deepEqual(await bad({ options: opts(...Array.from({ length: DECISION_OPTIONS_MAX + 1 }, (_, i) => `o${i}`)) }), ['FIELD_INVALID']);
  assert.deepEqual(await bad({ options: opts('a', 'a') }), ['DUPLICATE_ID']);
  assert.deepEqual(await bad({ decider: 'robot' }), ['FIELD_INVALID']);
  assert.deepEqual(await bad({ question: '  ' }), ['FIELD_INVALID']);
  assert.deepEqual(await bad({ options: [{ id: 'a', label: '' }, { id: 'B!', label: 'b' }] }), ['FIELD_INVALID', 'FIELD_INVALID']);
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('d', 'decision')])])), ['FIELD_INVALID'], 'the decision field is required');
  assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [step('f', 'freeform', { decision: { question: 'q', decider: 'human', options: opts('a', 'b') } })])])), ['TYPE_FIELD_MISMATCH']);
  const p = await h.engine.createProtocol(protocolBody([phase('p1', [decision('d', { artifactsRequired: true }, { options: opts(...Array.from({ length: DECISION_OPTIONS_MAX }, (_, i) => `o${i}`)) })])]));
  assert.equal(p.phases[0].steps[0].decision.options.length, DECISION_OPTIONS_MAX);
  assert.equal(p.phases[0].steps[0].artifactsRequired, true, 'a justification may require artifacts');
});

test('a malformed when is FIELD_INVALID', async () => {
  const h = await makeEngine();
  for (const w of ['d', { step: 'd' }, { step: 'd', options: [] }, { step: 'd', options: [1] }, { step: '', options: ['a'] }, { step: 'd', options: ['a'], extra: 1 }]) {
    assert.deepEqual(await definitionErrors(h, protocolBody([phase('p1', [decision('d'), step('s', 'freeform', { when: w })])])), ['FIELD_INVALID'], JSON.stringify(w));
  }
});

test('each CONDITION_* code: unknown step, a non-decision, a forward or self reference, an unknown option', async () => {
  const h = await makeEngine();
  const codes = (phases) => definitionErrors(h, protocolBody(phases));
  assert.deepEqual(await codes([phase('p1', [decision('d'), step('s', 'freeform', when('ghost', 'a'))])]), ['CONDITION_UNKNOWN']);
  assert.deepEqual(await codes([phase('p1', [step('f'), step('s', 'freeform', when('f', 'a'))])]), ['CONDITION_NOT_DECISION']);
  assert.deepEqual(await codes([phase('p1', [step('s', 'freeform', when('d', 'a')), decision('d')])]), ['CONDITION_FORWARD'], 'later in the same phase');
  assert.deepEqual(await codes([phase('p1', [step('s', 'freeform', when('d', 'a'))]), phase('p2', [decision('d')])]), ['CONDITION_FORWARD'], 'a later phase');
  assert.deepEqual(await codes([phase('p1', [decision('d', when('d', 'a'))])]), ['CONDITION_FORWARD'], 'itself');
  assert.deepEqual(await codes([{ ...phase('p1', [decision('d')]), ...when('d', 'a') }]), ['CONDITION_FORWARD'], 'a phase on its own decision');
  const unknown = await refused(h.engine.createProtocol(protocolBody([phase('p1', [decision('d'), step('s', 'freeform', when('d', 'a', 'zz'))])])), 'DEFINITION_INVALID');
  assert.deepEqual(unknown.details.errors.map((e) => [e.code, e.path]), [['CONDITION_OPTION_UNKNOWN', 'phases[0].steps[1].when']]);
  assert.match(unknown.details.errors[0].message, /'zz'.*a, b/);
  assert.deepEqual(await codes([phase('p1', [decision('d')]), { ...phase('p2', [step('s')]), ...when('d', 'c') }]), ['CONDITION_OPTION_UNKNOWN']);
});

test('a same-phase condition is an implicit dependency: a decision depending on its own branch is a DEPENDENCY_CYCLE', async () => {
  const h = await makeEngine();
  const e = await refused(h.engine.createProtocol(protocolBody([phase('p1', [decision('d', { dependsOn: ['s'] }), step('s', 'freeform', when('d', 'a'))])])), 'DEFINITION_INVALID');
  const cycle = e.details.errors.find((x) => x.code === 'DEPENDENCY_CYCLE');
  assert.match(cycle.message, /d -> s -> d|s -> d -> s/);
});

test('the stored form keeps when only where given, with options deduplicated; nested and cross-phase conditions are accepted', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(protocolBody([
    phase('p1', [decision('d1'), decision('d2', when('d1', 'a', 'a')), step('s', 'freeform', when('d2', 'b', 'a', 'b')), step('plain')]),
    { ...phase('p2', [step('t', 'freeform', when('d1', 'b'))]), ...when('d2', 'a') },
    phase('p3', [step('u')]),
  ]));
  const [p1, p2, p3] = p.phases;
  assert.deepEqual(p1.steps[1].when, { step: 'd1', options: ['a'] });
  assert.deepEqual(p1.steps[2].when, { step: 'd2', options: ['b', 'a'] });
  assert.equal('when' in p1.steps[3], false);
  assert.equal('when' in p1, false);
  assert.deepEqual(p2.when, { step: 'd2', options: ['a'] });
  assert.deepEqual(p2.steps[0].when, { step: 'd1', options: ['b'] });
  assert.equal('when' in p3, false);
  assert.deepEqual(p1.steps[0].decision, { question: 'Which?', decider: 'worker', options: opts('a', 'b') });
});

test('a non-object phase or step before others leaves every later error at its own body path, over validateProtocol and HTTP', async () => {
  const { validateProtocol } = await import('../src/validate.js');
  const { api, startServer } = await import('./_helpers.mjs');
  const pathsOf = (body) => {
    try { validateProtocol(body, { protocols: new Map() }); } catch (e) { assert.equal(e.code, 'DEFINITION_INVALID'); return e.details.errors.map((x) => [x.code, x.path]); }
    throw new Error('expected DEFINITION_INVALID');
  };
  const p = (id, steps, extra = {}) => ({ id, title: id, steps, ...extra });
  // A valid condition behind a junk phase: only the junk phase is reported.
  const shifted = { name: 'x', phases: ['not-a-phase', p('p', [decision('d'), step('s', 'freeform', when('d', 'a'))])] };
  assert.deepEqual(pathsOf(shifted), [['FIELD_INVALID', 'phases[0]']]);
  // Junk steps and phases before real errors: each real error names its body path.
  assert.deepEqual(pathsOf({ name: 'x', phases: [7, p('p', ['junk', step('s', 'freeform', when('d', 'a')), decision('d')]), p('q', [step('t', 'freeform', { ...when('d', 'zz'), dependsOn: ['s'] })], when('d', 'b'))] }), [
    ['FIELD_INVALID', 'phases[0]'], ['FIELD_INVALID', 'phases[1].steps[0]'],
    ['DEPENDENCY_CROSS_PHASE', 'phases[2].steps[0].dependsOn'],
    ['CONDITION_FORWARD', 'phases[1].steps[1].when'], ['CONDITION_OPTION_UNKNOWN', 'phases[2].steps[0].when'],
  ]);
  // Dependencies inside one phase behind a junk phase are not cross-phase; a cycle names its body phase.
  assert.deepEqual(pathsOf({ name: 'x', phases: [null, p('p', [step('a', 'freeform', { dependsOn: ['b'] }), step('b', 'freeform', { dependsOn: ['a'] })])] }), [['FIELD_INVALID', 'phases[0]'], ['DEPENDENCY_CYCLE', 'phases[1].steps']]);

  const h = await makeEngine();
  const s = await startServer(h);
  const res = await api(s.url, 'POST', '/api/protocols', shifted);
  assert.deepEqual([res.status, res.json.code, res.json.details.errors.map((x) => x.path)], [400, 'DEFINITION_INVALID', ['phases[0]']]);
});
