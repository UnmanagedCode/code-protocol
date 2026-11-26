import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { CSP } from '../server.js';
import { api, cleanup, makeEngine, startServer } from './_helpers.mjs';

afterEach(cleanup);

test('the placeholder page is served with <title> and <h1> "Code Protocol" and the relative bridge and theme links, bridge first in <head>', async () => {
  const s = await startServer(await makeEngine());
  const r = await api(s.url, 'GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.text, /<title>Code Protocol<\/title>/);
  assert.match(r.text, /<h1>Code Protocol<\/h1>/);
  const head = /<head>([\s\S]*?)<\/head>/.exec(r.text)[1];
  assert.match(head.trim(), /^<script src="\.\.\/\.\.\/pluginBridge\.js"><\/script>/);
  assert.match(head, /<link rel="stylesheet" href="\.\.\/\.\.\/pluginTheme\.css">/);
});

test('every response carries the CSP and nosniff, API and 404 included', async () => {
  const s = await startServer(await makeEngine());
  for (const p of ['/', '/api/health', '/nope', '/api/nope']) {
    const r = await api(s.url, 'GET', p);
    assert.equal(r.headers.get('content-security-policy'), CSP, p);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
  }
});

test('/api/health answers {ok:true}; unknown paths are 404', async () => {
  const s = await startServer(await makeEngine());
  assert.deepEqual((await api(s.url, 'GET', '/api/health')).json, { ok: true });
  assert.equal((await api(s.url, 'GET', '/nope')).status, 404);
  assert.equal((await api(s.url, 'GET', '/api/nope')).status, 404);
});
