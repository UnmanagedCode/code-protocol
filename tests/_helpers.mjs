import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createCc } from '../src/cc.js';
import { createServer } from '../server.js';
import { buildApp } from '../src/wire.js';

// No test may resolve the real projects root.
delete process.env.PROJECTS_ROOT;

// ---- temp data dirs ----
const dirs = new Set();
const closers = new Set();
export async function freshDataDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'code-protocol-'));
  dirs.add(dir);
  return dir;
}
// Closes every fake cc and server, then removes every temp dir (use in afterEach).
export async function cleanup() {
  for (const c of [...closers].reverse()) await c();
  closers.clear();
  for (const d of dirs) await fs.rm(d, { recursive: true, force: true });
  dirs.clear();
}

// ---- callers (cc forward `caller` objects) ----
export const CONDUCTOR = { sessionId: 'c0nd0001', project: '.conduct' };
export const OTHER_CONDUCTOR = { sessionId: 'c0nd0002', project: '.conduct' };
export const WORKER_A = { sessionId: 'w0rker0a', project: 'demo' };
export const WORKER_B = { sessionId: 'w0rker0b', project: 'demo' };
export const WORKER_C = { sessionId: 'w0rker0c', project: 'demo' };
export const ANON = { sessionId: null, project: null };

// ---- fake cc ----
// An in-process HTTP server answering the cc routes the plugin calls, from
// programmable handlers; every request is recorded as {method, path, body}.
// Handlers return {status, json}; they may be async (a held exec). `setHost((req, res) => boolean)` is a
// raw seam consulted first: returning true means it answered (a page host serving files or proxying).
export async function fakeCc() {
  const requests = [];
  let exec = () => ({ status: 200, json: { exitCode: 0, stdout: '', stderr: '', encoding: 'utf8', durationMs: 5 } });
  let sendPrompt = () => ({ status: 200, json: { ok: true } });
  let instances = [];
  let host = () => false;
  const server = http.createServer((req, res) => {
    if (host(req, res)) return;
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, path: req.url, body });
      let out;
      if (req.method === 'POST' && req.url === '/api/exec') out = await exec(body);
      else if (req.method === 'POST' && req.url === '/mcp/tools/send_prompt') out = await sendPrompt(body);
      else if (req.method === 'GET' && req.url === '/api/instances') out = { status: 200, json: instances };
      else out = { status: 404, json: { error: 'no route', code: 'NOT_FOUND' } };
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { CONDUCTOR_URL: base, CONDUCTOR_MCP_URL: `${base}/mcp` };
  const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  closers.add(close);
  return {
    env,
    requests,
    execs: () => requests.filter((r) => r.path === '/api/exec'),
    prompts: () => requests.filter((r) => r.path === '/mcp/tools/send_prompt'),
    setExec(fn) { exec = fn; },
    setSendPrompt(fn) { sendPrompt = fn; },
    setInstances(rows) { instances = rows; },
    setHost(fn) { host = fn; },
    close,
  };
}

// A fake exec handler that really runs `argv` on this machine, in the temp dir
// `roots` maps `<project>/<worktree or empty>` to — the artifact read script then
// meets real files and symlinks. An unmapped target answers PROJECT_UNKNOWN.
export function localExec(roots) {
  return (body) => {
    const cwd = roots[`${body.project}/${body.worktree ?? ''}`];
    if (!cwd) return { status: 404, json: { error: `unknown project ${body.project}`, code: 'PROJECT_UNKNOWN' } };
    const r = spawnSync(body.argv[0], body.argv.slice(1), { cwd, encoding: 'utf8', timeout: 5000 });
    return { status: 200, json: { exitCode: r.status, stdout: r.stdout, stderr: r.stderr, encoding: 'utf8', durationMs: 1 } };
  };
}

// ---- engine wiring ----
// A fake clock (advance with clock.tick(ms)) and a recording scheduler (run the
// queued callbacks with sched.runAll()) replace real time.
export function fakeClock(start = Date.parse('2026-01-01T00:00:00Z')) {
  let t = start;
  return { now: () => t, tick: (ms) => { t += ms; } };
}
export function fakeSchedule() {
  const queue = [];
  return {
    schedule: (fn, ms) => queue.push({ fn, ms }),
    queue,
    async runAll() {
      const fns = queue.splice(0);
      for (const { fn } of fns) fn();
    },
  };
}

export async function makeEngine({ dataDir, cc, clock = fakeClock(), sched = fakeSchedule(), checkWaitMs = 2000 } = {}) {
  const dir = dataDir ?? await freshDataDir();
  const fake = cc ?? await fakeCc();
  const ccClient = createCc({ env: fake.env, log: quietLog });
  const app = buildApp({ dataDir: dir, cc: ccClient, now: clock.now, schedule: sched.schedule, checkWaitMs, log: quietLog });
  closers.add(async () => { await app.engine.idle(); await app.notifier.idle(); });
  return { ...app, dataDir: dir, cc: fake, ccClient, clock, sched };
}

export const quietLog = { warn() {}, error() {}, log() {} };

// Starts the HTTP server on port 0 around an engine; returns {url, close}.
export async function startServer(h, { distDir, sseMaxClients } = {}) {
  const server = createServer({ engine: h.engine, cc: h.ccClient, ...(distDir ? { distDir } : {}), ...(sseMaxClients ? { sseMaxClients } : {}), log: quietLog });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  closers.add(close);
  return { url, close };
}

export async function api(url, method, p, body) {
  const res = await fetch(url + p, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text, headers: res.headers };
}

// ---- actor shorthands (the engine takes actors; MCP turns callers into them) ----
export { actorFromCaller as actor } from '../src/identity.js';
export { HUMAN } from '../src/identity.js';

// ---- protocol builders ----
export const step = (id, type = 'freeform', extra = {}) => ({ id, title: `Step ${id}`, dod: `${id} is done`, type, ...extra });
export const phase = (id, steps) => ({ id, title: `Phase ${id}`, steps });
export const protocolBody = (phases, name = 'Test protocol') => ({ name, phases });

// Creates a protocol and starts a run of it assigned to CONDUCTOR.
export async function startRunOf(h, phases, { project = 'demo', worktree = null, caller = CONDUCTOR } = {}) {
  const { actorFromCaller } = await import('../src/identity.js');
  const p = await h.engine.createProtocol(protocolBody(phases));
  const runId = await h.engine.startRun({ protocolId: p.id, project, worktree }, actorFromCaller(caller));
  return { protocolId: p.id, runId };
}

export const stepOf = (h, runId, stepId) => h.engine.peekRun(runId).steps[stepId];

// Asserts that `promise` rejects with a CodedError carrying `code`.
export async function refused(promise, code) {
  try {
    await promise;
  } catch (e) {
    if (e.code !== code) throw new Error(`expected refusal ${code}, got ${e.code ?? 'no code'}: ${e.message}`);
    return e;
  }
  throw new Error(`expected refusal ${code}, but it succeeded`);
}
