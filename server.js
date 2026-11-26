import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCc } from './src/cc.js';
import { buildRoutes } from './src/routes.js';
import { buildApp, dataDirFromEnv } from './src/wire.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Sent on every response, API, 404 and error responses included.
export const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'";

const sendText = (res, status, text) => res.status(status).type('text/plain').send(text);

// The only files served from dist: a name starting with a letter or digit, one of
// these extensions, at the root or under assets/. `.map`, dotfiles and `.vite/` never match.
const ASSET_RE = /^\/((?:assets\/)?[A-Za-z0-9][A-Za-z0-9_-]*\.(html|js|css|svg|png|ico|webmanifest))$/;

// `distDir` is injectable so tests can serve a fixture build.
export function createServer({ engine, cc, distDir = path.join(__dirname, 'frontend', 'dist'), sseMaxClients, log = console }) {
  // Read per request, so a UI built while the backend runs is served without a restart.
  const built = () => fs.existsSync(path.join(distDir, 'index.html'));
  // True when `rel` resolves, symlinks included, to a file inside distDir. Nothing is cached.
  const inside = (rel) => {
    try {
      const root = fs.realpathSync(distDir);
      return fs.realpathSync(path.join(root, rel)).startsWith(root + path.sep);
    } catch { return false; }
  };
  let warnedUnbuilt = false;

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' });
    next();
  });
  // API first so /api/* is never shadowed by a static file.
  app.use('/api', buildRoutes({ engine, cc, sseMaxClients, log }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let p;
    try { p = decodeURIComponent(req.path); } catch { return next(); }
    const m = p === '/' ? [p, 'index.html', 'html'] : ASSET_RE.exec(p);
    if (!m) return next();
    if (!built()) {
      if (m[2] !== 'html') return next();
      if (!warnedUnbuilt) {
        warnedUnbuilt = true;
        log.error(`UI not built: ${path.join(distDir, 'index.html')} is missing — run npm install`);
      }
      return sendText(res, 503, 'UI not built — run npm install');
    }
    if (!inside(m[1])) return next();
    res.sendFile(m[1], { root: distDir, dotfiles: 'deny' }, (err) => { if (err) next(err.status === 404 ? undefined : err); });
  });
  app.use((req, res) => sendText(res, 404, 'Not found'));
  // Express's own error page would replace the CSP; this keeps it, and never echoes a path.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? err.statusCode ?? 500;
    if (status === 500) log.error(err);
    sendText(res, status, http.STATUS_CODES[status] ?? 'Error');
  });
  return http.createServer(app);
}

// A just-restarted instance may find the old listening socket lingering briefly.
function listenWithRetry(server, port, host, { tries = 40, delayMs = 100 } = {}) {
  return new Promise((resolve, reject) => {
    const attempt = (left) => {
      const onErr = (e) => {
        server.off('listening', onOk);
        if (e.code === 'EADDRINUSE' && left > 0) setTimeout(() => attempt(left - 1), delayMs);
        else reject(e);
      };
      const onOk = () => { server.off('error', onErr); resolve(); };
      server.once('error', onErr);
      server.once('listening', onOk);
      server.listen(port, host);
    };
    attempt(tries);
  });
}

export async function start({ env = process.env } = {}) {
  const cc = createCc({ env });
  const { engine, notifier } = buildApp({ dataDir: dataDirFromEnv(env), cc });
  const server = createServer({ engine, cc });
  const port = Number(env.PORT) || 7140;
  const host = '127.0.0.1';
  await listenWithRetry(server, port, host);
  notifier.start();
  console.log(`code-protocol listening on http://${host}:${server.address().port}`);
  return server;
}

// Direct-run guard: only auto-start as `node server.js`, so tests can import it.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch((e) => { console.error(e); process.exit(1); });
}
