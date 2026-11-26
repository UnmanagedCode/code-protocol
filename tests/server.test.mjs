import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CSP } from '../server.js';
import { api, cleanup, makeEngine, startServer } from './_helpers.mjs';

afterEach(cleanup);

// The page is servable per the plugin-UI host contract, against a fixture build
// (no `npm install` needed); tests/dist.test.mjs checks the real build.

const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(d); return d; };

function fixtureDist() {
  const dir = tmp('code-protocol-dist-');
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.mkdirSync(path.join(dir, '.vite'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>fixture</title>');
  fs.writeFileSync(path.join(dir, 'theme-init.js'), '// theme');
  fs.writeFileSync(path.join(dir, 'assets', 'app-AbC_1.js'), 'export {};');
  fs.writeFileSync(path.join(dir, 'assets', 'app-AbC_1.js.map'), '{}');
  fs.writeFileSync(path.join(dir, 'assets', 'app-AbC_1.js.MAP'), '{}');
  fs.writeFileSync(path.join(dir, '.vite', 'manifest.json'), '{}');
  fs.writeFileSync(path.join(dir, '.hidden.js'), '// dotfile');
  // A symlink leading outside dist must not be followed.
  const outside = tmp('code-protocol-outside-');
  fs.writeFileSync(path.join(outside, 'secret.js'), '// secret');
  fs.symlinkSync(path.join(outside, 'secret.js'), path.join(dir, 'leak.js'));
  return dir;
}

const get = async (distDir, paths) => {
  const s = await startServer(await makeEngine(), { distDir });
  const out = {};
  for (const p of paths) out[p] = await api(s.url, 'GET', p);
  return out;
};
const assertHeaders = (r, what) => {
  assert.equal(r.headers.get('content-security-policy'), CSP, `${what}: CSP`);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff', `${what}: nosniff`);
};

test('the CSP is the strict plugin-page policy: style-src \'self\' with no inline allowance', () => {
  assert.equal(CSP, "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'");
});

test('a built dist serves / and its assets', async () => {
  const r = await get(fixtureDist(), ['/', '/index.html', '/theme-init.js', '/assets/app-AbC_1.js']);
  for (const p of ['/', '/index.html']) {
    assert.equal(r[p].status, 200, p);
    assert.match(r[p].text, /<title>fixture<\/title>/);
  }
  assert.equal(r['/theme-init.js'].status, 200);
  assert.equal(r['/assets/app-AbC_1.js'].status, 200);
  assert.equal(r['/assets/app-AbC_1.js'].text, 'export {};');
});

test('a built dist serves nothing but the allowlist: no .map, no dotfile, no .vite manifest, no symlink out of dist', async () => {
  const paths = [
    '/assets/app-AbC_1.js.map', '/assets/app-AbC_1.js.MAP', '/assets/app-AbC_1%2Ejs%2Emap', '/.hidden.js', '/%2Ehidden.js',
    '/.vite/manifest.json', '/leak.js', '/assets/', '/assets', '/nope.js', '/../server.js', '/pluginBridge.js', '/pluginTheme.css',
  ];
  const r = await get(fixtureDist(), paths);
  for (const p of paths) {
    assert.equal(r[p].status, 404, p);
    assert.equal(r[p].text, 'Not found', p);
  }
});

test('while the UI is unbuilt: / and .html answer a plain-text 503, other UI paths 404, /api/health stays up, the missing build is logged once', async () => {
  const missing = path.join(os.tmpdir(), `code-protocol-no-dist-${process.pid}-${Date.now()}`);
  const logged = [];
  const { createServer } = await import('../server.js');
  const h = await makeEngine();
  const server = createServer({ engine: h.engine, cc: h.ccClient, distDir: missing, log: { ...console, error: (...a) => logged.push(a), warn() {}, log() {} } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of ['/', '/index.html', '/other.html']) {
      const r = await api(url, 'GET', p);
      assert.equal(r.status, 503, p);
      assert.match(r.headers.get('content-type'), /text\/plain/);
      assert.match(r.text, /^UI not built — run npm install$/);
      assertHeaders(r, p);
    }
    for (const p of ['/pluginBridge.js', '/pluginTheme.css', '/assets/x.js', '/theme-init.js']) {
      const r = await api(url, 'GET', p);
      assert.equal(r.status, 404, p);
      assertHeaders(r, p);
    }
    assert.deepEqual((await api(url, 'GET', '/api/health')).json, { ok: true });
    assert.equal(logged.length, 1);
    assert.match(String(logged[0][0]), /index\.html is missing/);
  } finally {
    await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  }
});

test('every response carries the CSP and nosniff: 200, 404, 503, API results and errors', async () => {
  const dist = fixtureDist();
  const paths = ['/', '/theme-init.js', '/assets/app-AbC_1.js.map', '/nope', '/api/health', '/api/nope', '/api/protocols/p-0000000000'];
  const r = await get(dist, paths);
  for (const p of paths) assertHeaders(r[p], p);
  const unbuilt = await get(path.join(dist, 'nowhere'), ['/', '/x.js']);
  for (const p of ['/', '/x.js']) assertHeaders(unbuilt[p], `unbuilt ${p}`);
});

test('an error past the API router answers only the status text, never the error message or a path', async () => {
  const dist = fixtureDist();
  const s = await startServer(await makeEngine(), { distDir: dist });
  const bad = await fetch(`${s.url}/api/protocols`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(bad.status, 400);
  assertHeaders(bad, 'malformed JSON');
  assert.doesNotMatch(await bad.text(), /Unexpected|JSON at position|node_modules/);
});

test('/api/health answers {ok:true}; unknown paths are 404', async () => {
  const s = await startServer(await makeEngine(), { distDir: fixtureDist() });
  assert.deepEqual((await api(s.url, 'GET', '/api/health')).json, { ok: true });
  assert.equal((await api(s.url, 'GET', '/nope')).status, 404);
  assert.equal((await api(s.url, 'GET', '/api/nope')).status, 404);
});
