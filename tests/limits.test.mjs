import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../src/limits.js';
import { HUMAN, api, cleanup, makeEngine, phase, protocolBody, startServer, step } from './_helpers.mjs';

afterEach(cleanup);

// JSON escapes a UTF-16 code unit to at most 6 bytes (\uXXXX).
const ESCAPE_MAX = 6;

test('the worst-case submission body (proof, content budget, every file artifact field) fits HTTP_BODY_MAX_BYTES', () => {
  const fileArtifactChars = L.ARTIFACTS_MAX * (L.PATH_MAX_CHARS + 2 * L.TITLE_MAX_CHARS + 32);
  const chars = L.PROOF_MAX_CHARS + L.CONTENT_ARTIFACTS_TOTAL_MAX_CHARS + fileArtifactChars;
  const envelope = 4096; // keys, quotes, ids, caller
  assert.ok(chars * ESCAPE_MAX + envelope <= L.HTTP_BODY_MAX_BYTES, `${chars * ESCAPE_MAX + envelope} > ${L.HTTP_BODY_MAX_BYTES}`);
  assert.ok(L.CONTENT_ARTIFACT_MAX_CHARS <= L.CONTENT_ARTIFACTS_TOTAL_MAX_CHARS);
});

test('a maximal sign-off whose every character JSON-escapes to 6 bytes is accepted, not refused 413', async () => {
  const h = await makeEngine();
  const s = await startServer(h);
  const p = await h.engine.createProtocol(protocolBody([phase('one', [step('ok', 'human')])]));
  const runId = await h.engine.startRun({ protocolId: p.id }, HUMAN);
  const worst = (n) => '\u0001'.repeat(n);
  const n = Math.floor(L.CONTENT_ARTIFACTS_TOTAL_MAX_CHARS / L.CONTENT_ARTIFACT_MAX_CHARS);
  const body = { proof: worst(L.PROOF_MAX_CHARS), artifacts: Array.from({ length: n }, () => ({ content: worst(L.CONTENT_ARTIFACT_MAX_CHARS), label: worst(L.TITLE_MAX_CHARS) })) };
  assert.ok(Buffer.byteLength(JSON.stringify(body)) >= ESCAPE_MAX * (L.PROOF_MAX_CHARS + n * L.CONTENT_ARTIFACT_MAX_CHARS), 'every character is escaped');
  const r = await api(s.url, 'POST', `/api/runs/${runId}/steps/ok/signoff`, body);
  assert.equal(r.status, 200, JSON.stringify(r.json)?.slice(0, 200));
});
