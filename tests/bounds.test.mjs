import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ARTIFACT_TEXT_TOTAL_MAX_CHARS, CONTENT_ARTIFACT_MAX_CHARS, PROOF_MAX_CHARS, REASON_MAX_CHARS, TRAIL_MAX_ENTRIES } from '../src/limits.js';
import { CONDUCTOR, WORKER_A, WORKER_B, actor, api, cleanup, makeEngine, phase, protocolBody, startServer, step, stepOf } from './_helpers.mjs';

afterEach(cleanup);
const WA = actor(WORKER_A);
const WB = actor(WORKER_B);

// The largest submission a caller may store: a full proof and the whole artifact text budget.
const maxArtifacts = () => Array.from({ length: Math.floor(ARTIFACT_TEXT_TOTAL_MAX_CHARS / CONTENT_ARTIFACT_MAX_CHARS) }, (_, i) => ({ content: String(i).repeat(CONTENT_ARTIFACT_MAX_CHARS), label: `blob ${i}` }));
const runFileBytes = (h, runId) => fs.statSync(path.join(h.dataDir, 'runs', `${runId}.json`)).size;

// Run-file size bounds these loops must stay under once the trail is full
// (ASCII payloads, so chars = bytes; measured sizes in parentheses):
// - quorum loop: TRAIL_MAX_ENTRIES entries ≈ 33 attested entries × a REASON_MAX_CHARS
//   note (≈132 KB) + 67 submitted/quorum-failed summaries (≈1.4 KB each, ≈94 KB)
//   ≈ 228 KB, plus one lastCleared copy of the auto-rejected submission
//   (PROOF_MAX_CHARS + ARTIFACT_TEXT_TOTAL_MAX_CHARS ≈ 151 KB) ≈ 380 KB (379714) < 512 KiB.
// - signoff loop: ≈ 50 reopened entries × (REASON_MAX_CHARS reason + ≈1.4 KB summary)
//   + 50 signed-off summaries ≈ 328 KB, plus one lastCleared copy of the reopened
//   sign-off ≈ 151 KB ≈ 480 KB (480075) < 768 KiB.
const QUORUM_LOOP_BOUND_BYTES = 512 * 1024;
const SIGNOFF_LOOP_BOUND_BYTES = 768 * 1024;

test('a worker-only submit → object → quorum-failed loop stops growing the run file once the trail is full', async () => {
  const h = await makeEngine();
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('q', 'quorum', { quorum: { required: 1, of: 1 } })])]));
  const runId = await h.engine.startRun({ protocolId: p.id }, actor(CONDUCTOR));
  const proof = 'p'.repeat(PROOF_MAX_CHARS);
  const cycle = async () => {
    await h.engine.submitProof(runId, 'q', { proof, artifacts: maxArtifacts() }, WA);
    await h.engine.attest(runId, 'q', { verdict: 'object', note: 'n'.repeat(REASON_MAX_CHARS) }, WB);
  };
  const n = Math.ceil(TRAIL_MAX_ENTRIES / 3) + 1; // 3 entries per cycle: submitted, attested, quorum-failed
  for (let i = 0; i < n; i++) await cycle();
  const full = runFileBytes(h, runId);
  for (let i = 0; i < n; i++) await cycle();
  const later = runFileBytes(h, runId);
  const st = stepOf(h, runId, 'q');
  assert.equal(st.trail.length, TRAIL_MAX_ENTRIES);
  assert.ok(st.trailDropped > 0, 'older entries are counted as dropped');
  assert.ok(later <= full + 1024, `no growth once full: ${full} → ${later}`);
  assert.ok(later < QUORUM_LOOP_BOUND_BYTES, `${later} < ${QUORUM_LOOP_BOUND_BYTES}`);
  assert.ok(st.trail.every((e) => !e.submission || !('proof' in e.submission)), 'trail entries hold summaries, never the full proof');
});

test('an HTTP signoff → reopen loop on a human step stops growing the run file once the trail is full', async () => {
  const h = await makeEngine();
  const s = await startServer(h);
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('ok', 'human')])]));
  const runId = await h.engine.startRun({ protocolId: p.id }, actor(CONDUCTOR));
  const proof = 'p'.repeat(PROOF_MAX_CHARS);
  const cycle = async () => {
    assert.equal((await api(s.url, 'POST', `/api/runs/${runId}/steps/ok/signoff`, { proof, artifacts: maxArtifacts() })).status, 200);
    assert.equal((await api(s.url, 'POST', `/api/runs/${runId}/steps/ok/reopen`, { reason: 'r'.repeat(REASON_MAX_CHARS) })).status, 200);
  };
  const n = Math.ceil(TRAIL_MAX_ENTRIES / 2) + 1; // 2 entries per cycle: signed-off, reopened
  for (let i = 0; i < n; i++) await cycle();
  const full = runFileBytes(h, runId);
  for (let i = 0; i < n; i++) await cycle();
  const later = runFileBytes(h, runId);
  await h.notifier.idle();
  assert.equal(stepOf(h, runId, 'ok').trail.length, TRAIL_MAX_ENTRIES);
  assert.ok(later <= full + 1024, `no growth once full: ${full} → ${later}`);
  assert.ok(later < SIGNOFF_LOOP_BOUND_BYTES, `${later} < ${SIGNOFF_LOOP_BOUND_BYTES}`);
  assert.ok(h.store.outbox().length <= 1, 'at most one pending message for the run');
});
