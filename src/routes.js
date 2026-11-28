import express from 'express';
import { CodedError, statusFor } from './errors.js';
import { HUMAN, isConductorProject } from './identity.js';
import { HTTP_BODY_MAX_BYTES, SSE_MAX_CLIENTS } from './limits.js';
import { createMcp, refusalBody } from './mcp.js';
import * as V from './views.js';

// The HTTP API under /api (docs/protocol.md). Every route acts as HUMAN; a refusal
// answers HTTP_STATUS[code] with {error, code, details?}.
const DEAD_STATUSES = new Set(['exited', 'crashed']);
const SSE_KEEPALIVE_MS = 25000;

export function buildRoutes({ engine, cc, log = console, sseMaxClients = SSE_MAX_CLIENTS }) {
  const r = express.Router();
  const mcp = createMcp(engine, { log });
  let sseClients = 0;
  r.use(express.json({ limit: HTTP_BODY_MAX_BYTES }));

  // Wraps a handler: CodedError → its status; anything else → 500 INTERNAL.
  const h = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof CodedError) {
        res.status(statusFor(e.code)).json(refusalBody(e));
        return;
      }
      log.error('code-protocol: request failed', e);
      res.status(500).json({ error: 'internal error (details in the plugin log)', code: 'INTERNAL' });
    }
  };
  const fullRun = (run) => ({
    run: { ...V.runView(engine, run, { trail: true }), definition: run.definition },
  });

  r.get('/health', (req, res) => res.json({ ok: true }));

  r.post('/mcp', async (req, res) => {
    const { status, body } = await mcp.handle(req.body);
    res.status(status).json(body);
  });

  // ---- protocols ----
  r.get('/protocols', h((req, res) => res.json({ protocols: engine.listProtocols().map(V.protocolSummary) })));
  r.post('/protocols', h(async (req, res) => res.status(201).json({ protocol: await engine.createProtocol(req.body) })));
  r.get('/protocols/:id', h((req, res) => res.json({ protocol: engine.getProtocol(req.params.id) })));
  r.put('/protocols/:id', h(async (req, res) => res.json({ protocol: await engine.updateProtocol(req.params.id, req.body) })));
  r.delete('/protocols/:id', h(async (req, res) => { await engine.deleteProtocol(req.params.id); res.status(204).end(); }));

  // ---- runs ----
  r.get('/runs', h((req, res) => res.json({ runs: engine.listRuns(req.query.status ?? 'active').map((run) => V.runBrief(engine, run)) })));
  r.post('/runs', h(async (req, res) => {
    const b = req.body ?? {};
    const id = await engine.startRun({ protocolId: b.protocolId, title: b.title, project: b.project, worktree: b.worktree, conductorSessionId: b.conductorSessionId, params: b.params }, HUMAN);
    res.status(201).json({ run: V.runView(engine, engine.getRun(id)) });
  }));
  r.get('/runs/:id', h((req, res) => res.json(fullRun(engine.getRun(req.params.id)))));
  r.patch('/runs/:id', h(async (req, res) => {
    const id = await engine.patchRun(req.params.id, req.body);
    res.json({ run: V.runBrief(engine, engine.getRun(id)) });
  }));
  r.delete('/runs/:id', h(async (req, res) => { await engine.deleteRun(req.params.id); res.status(204).end(); }));

  const stepRoute = (fn, status = 200) => h(async (req, res) => {
    const out = await fn(req.params.id, req.params.stepId, req.body ?? {});
    res.status(status).json(V.stepResult(engine, out));
  });
  r.post('/runs/:id/steps/:stepId/signoff', stepRoute((id, stepId, b) => engine.humanSignoff(id, stepId, { proof: b.proof, option: b.option, artifacts: b.artifacts }, HUMAN)));
  r.post('/runs/:id/steps/:stepId/reopen', stepRoute((id, stepId, b) => engine.reopen(id, stepId, { reason: b.reason, itemId: b.itemId }, HUMAN)));
  r.post('/runs/:id/steps/:stepId/check', stepRoute((id, stepId) => engine.runCheck(id, stepId, HUMAN, { wait: 0 }), 202));

  // ---- live conductors (for assignment) ----
  r.get('/conductors', h(async (req, res) => {
    const rows = await cc.instances();
    const conductors = rows
      .filter((row) => isConductorProject(row?.project) && typeof row.sessionId === 'string' && !DEAD_STATUSES.has(row.status))
      .map((row) => ({ sessionId: row.sessionId, displayLabel: row.displayLabel ?? null, status: row.status ?? null }));
    res.json({ conductors });
  }));

  // ---- server-sent change events ----
  // A client that stops reading (write() returns false) is dropped rather than
  // buffered without bound; it reconnects and re-reads state.
  r.get('/events', (req, res) => {
    if (sseClients >= sseMaxClients) {
      res.status(statusFor('TOO_MANY_STREAMS')).json({ error: `at most ${sseMaxClients} event streams may be open`, code: 'TOO_MANY_STREAMS' });
      return;
    }
    sseClients++;
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (chunk) => { if (!res.destroyed && !res.write(chunk)) res.destroy(); };
    const onChange = (ev) => send(`data: ${JSON.stringify(ev)}\n\n`);
    const keepalive = setInterval(() => send(': keepalive\n\n'), SSE_KEEPALIVE_MS);
    keepalive.unref?.();
    let closed = false;
    res.on('close', () => {
      if (closed) return;
      closed = true;
      sseClients--;
      clearInterval(keepalive);
      engine.events.off('change', onChange);
    });
    engine.events.on('change', onChange);
    send(': connected\n\n');
  });

  r.use((req, res) => res.status(404).json({ error: `no route ${req.method} /api${req.path}`, code: 'NOT_FOUND' }));
  // A malformed JSON body (express.json) or other middleware error.
  r.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large') {
      res.status(statusFor('PAYLOAD_TOO_LARGE')).json({ error: `the request body exceeds ${HTTP_BODY_MAX_BYTES} bytes`, code: 'PAYLOAD_TOO_LARGE' });
      return;
    }
    if (err.type === 'entity.parse.failed') {
      res.status(statusFor('INVALID_ARGUMENT')).json({ error: 'bad request body: not valid JSON', code: 'INVALID_ARGUMENT' });
      return;
    }
    log.error('code-protocol: request failed', err);
    res.status(500).json({ error: 'internal error', code: 'INTERNAL' });
  });
  return r;
}
