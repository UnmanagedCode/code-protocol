// Self-test of `guard()` (ui.mjs), run before the golden path trusts it (npm run harness).
// Real Chromium, the same fake cc + ccHost + plugin wiring as the golden path. Each case runs in a fresh page
// with its own guard and states the invariant it pins. Exit 1 when any case does not behave as stated.
// It owns its browser context (no console relay) because several cases provoke errors on purpose.
import assert from 'node:assert/strict';
import { loadHarness } from './codePlaywright.mjs';
import { bootProtocol } from './boot.mjs';
import { ccHost, ccRootFiles, PLUGIN_PATH } from './ccHost.mjs';
import { guard } from './ui.mjs';
import { fakeCc, cleanup } from '../../tests/_helpers.mjs';

const files = ccRootFiles();
const { launchBrowser } = await loadHarness();
const fake = await fakeCc();
const srv = await bootProtocol({ conductorUrl: fake.env.CONDUCTOR_URL });
const PAGE = `${fake.env.CONDUCTOR_URL}${PLUGIN_PATH}`;
const useHost = (f) => fake.setHost(ccHost({ pluginUrl: srv.url, files: f }));

const api = async (method, p, body) => {
  const res = await fetch(srv.url + p, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};
const rejects = (promise, ...parts) => assert.rejects(promise, (e) => parts.every((p) => e.message.includes(p)) || assert.fail(`message lacks ${JSON.stringify(parts)}: ${e.message}`));
const load = async (page) => { await page.goto(`${PAGE}/`); await page.getByRole('heading', { level: 1, name: 'Code Protocol' }).waitFor(); };
const newProtocol = async () => (await api('POST', '/api/protocols', { name: 'Guard', phases: [{ id: 'a', title: 'A', steps: [{ id: 's', title: 'S', dod: '', type: 'freeform', dependsOn: [] }] }] })).json.protocol;
const put = (page, id, revision) => page.evaluate(({ url, rev }) => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ revision: rev, name: 'x', phases: [{ id: 'a', title: 'A', steps: [{ id: 's', title: 'S', dod: '', type: 'freeform', dependsOn: [] }] }] }) }).then((r) => r.status), { url: `api/protocols/${id}`, rev: revision });

const del = (page, id) => page.evaluate((url) => fetch(url, { method: 'DELETE' }).then((r) => r.status), `api/protocols/${id}`);
const step = { id: 's', title: 'S', dod: '', type: 'freeform', dependsOn: [] };
// A protocol another one uses as a sub-protocol: DELETE on it is refused with 409 PROTOCOL_IN_USE.
const usedProtocol = async () => {
  const child = await newProtocol();
  const parent = await api('POST', '/api/protocols', { name: 'Parent', phases: [{ id: 'a', title: 'A', steps: [{ ...step, type: 'subprotocol', protocolId: child.id }] }] });
  assert.equal(parent.status, 201, JSON.stringify(parent.json));
  return child;
};

const cases = [
  ['clean load passes, and the page got both cc root files (the host seam serves what live cc serves)', async (page, g) => {
    const seen = {};
    page.on('response', (r) => { seen[new URL(r.url()).pathname] = [r.status(), r.headers()['content-type']]; });
    await load(page);
    await g.assertClean('clean');
    assert.equal(seen['/pluginBridge.js']?.[0], 200);
    assert.match(seen['/pluginBridge.js'][1], /javascript/);
    assert.equal(seen['/pluginTheme.css']?.[0], 200);
    assert.match(seen['/pluginTheme.css'][1], /text\/css/);
  }],
  ['an unexpected 404 fails (the guard watches responses, not only console text)', async (page, g) => {
    await load(page);
    await page.evaluate(() => fetch('api/protocols/p-0000000000'));
    await rejects(g.assertClean('404'), '404', '/api/protocols/p-0000000000');
  }],
  ['a cc root file that is missing fails (no exemption for the host URLs)', async (page, g) => {
    const { '/pluginBridge.js': _omitted, ...rest } = files;
    useHost(rest);
    await load(page);
    await rejects(g.assertClean('missing'), 'pluginBridge.js');
  }],
  ['a failed subresource fails', async (page, g) => {
    await load(page);
    // The 404 body is text/plain, so Chromium refuses it as a stylesheet: a failed request, not a response.
    const answered = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/nope.css'));
    await page.evaluate(() => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'nope.css'; document.head.append(l); });
    await answered;
    await rejects(g.assertClean('subresource'), 'nope.css');
  }],
  ['an expected failure is accepted exactly once, inside its window (scoped by method, path, status)', async (page, g) => {
    await load(page);
    const p = await newProtocol();
    const at = `${PLUGIN_PATH}/api/protocols/${p.id}`;
    const done = g.expectFailure({ method: 'PUT', path: at, status: 409 });
    assert.equal(await put(page, p.id, p.revision + 5), 409);
    await done();
    await g.assertClean('expected 409');
  }],
  ['the same failure after its window closed fails', async (page, g) => {
    await load(page);
    const p = await newProtocol();
    const done = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/${p.id}`, status: 409 });
    assert.equal(await put(page, p.id, p.revision + 5), 409);
    await done();
    assert.equal(await put(page, p.id, p.revision + 5), 409);
    await rejects(g.assertClean('after'), '409');
  }],
  ['an expected failure that never happens fails', async (page, g) => {
    await load(page);
    const done = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/p-0000000000`, status: 409 });
    await rejects(Promise.resolve().then(done), 'did not happen');
  }],
  ['inside an expectation window a different failure still fails', async (page, g) => {
    await load(page);
    const p = await newProtocol();
    const done = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/${p.id}`, status: 409 });
    assert.equal(await put(page, p.id, p.revision + 5), 409);
    await page.evaluate(() => fetch('api/protocols/p-0000000000'));
    await done();
    await rejects(g.assertClean('other'), '404', 'p-0000000000');
  }],
  ['inside a PUT-409 window the same 409 on another protocol fails (the window is scoped by path)', async (page, g) => {
    await load(page);
    const [a, b] = [await newProtocol(), await newProtocol()];
    const done = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/${a.id}`, status: 409 });
    assert.equal(await put(page, a.id, a.revision + 5), 409);
    assert.equal(await put(page, b.id, b.revision + 5), 409);
    await done();
    await rejects(g.assertClean('other path'), '409', b.id);
  }],
  ['inside a PUT-409 window a DELETE 409 on the same path fails (the window is scoped by method)', async (page, g) => {
    await load(page);
    const p = await usedProtocol();
    const done = g.expectFailure({ method: 'PUT', path: `${PLUGIN_PATH}/api/protocols/${p.id}`, status: 409 });
    assert.equal(await put(page, p.id, p.revision + 5), 409);
    assert.equal(await del(page, p.id), 409);
    await done();
    await rejects(g.assertClean('other method'), '409', 'DELETE', p.id);
  }],
  ['a console.error fails (the console listener records errors)', async (page, g) => {
    await load(page);
    const logged = page.waitForEvent('console', (m) => m.type() === 'error');
    await page.evaluate(() => console.error('guard-check boom'));
    await logged;
    await rejects(g.assertClean('console'), 'console:', 'guard-check boom');
  }],
  ['an uncaught exception fails (the pageerror listener records it)', async (page, g) => {
    await load(page);
    const thrown = page.waitForEvent('pageerror');
    await page.evaluate(() => { setTimeout(() => { throw new Error('guard-check uncaught'); }, 0); });
    await thrown;
    await rejects(g.assertClean('pageerror'), 'pageerror:', 'guard-check uncaught');
  }],
  ['navigating away from a live stream is tolerated (eventsource ERR_ABORTED on api/events)', async (page, g) => {
    await load(page);
    await page.goto(`${PAGE}/?view=runs`);
    await page.getByRole('button', { name: 'Start run' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('view'), 'runs');
    await g.assertClean('navigation');
  }],
  ['any other aborted request fails (the stream tolerance is narrow)', async (page, g) => {
    await load(page);
    await page.evaluate(() => { const c = new AbortController(); fetch('api/protocols', { signal: c.signal }).catch(() => undefined); c.abort(); });
    await rejects(g.assertClean('abort'), 'ERR_ABORTED');
  }],
];

let failed = 0;
const browser = await launchBrowser({ headless: true });
try {
  for (const [name, fn] of cases) {
    useHost(files);
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await fn(page, await guard(page));
      console.log(`ok   ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}\n     ${String(e.message ?? e).split('\n')[0]}`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await srv.close();
  await cleanup();
}
console.log(failed === 0 ? 'guard-check OK' : `guard-check: ${failed} case(s) failed`);
process.exit(failed === 0 ? 0 : 1);
