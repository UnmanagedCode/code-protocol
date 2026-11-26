// What live cc does around a plugin page, for the harness: it serves the two root files the page links with
// `../../` and reverse-proxies `/plugins/<id>/…` to the plugin. Installed on the fake cc with `setHost`.
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';

export const PLUGIN_ID = 'code-protocol';
export const PLUGIN_PATH = `/plugins/${PLUGIN_ID}`;

const BRIDGE = ['web', 'src', 'features', 'views', 'pluginBridge.js'];
const TOKENS = ['web', 'src', 'themeTokens.css'];

function readSource(root, parts, what) {
  const file = path.join(root, ...parts);
  if (!existsSync(file)) throw new Error(`${what} not found at ${file}: CC_SOURCE_DIR must be a code-conductor checkout`);
  return readFileSync(file, 'utf8');
}

/**
 * cc's `/pluginBridge.js` and `/pluginTheme.css`, read from the checkout named by CC_SOURCE_DIR.
 * The theme is cc's `src/pluginTheme.ts` format (header comment, `/* cc:tokens *\/` marker, themeTokens.css)
 * without its Geist `@font-face` block: this page uses system fonts and never requests them.
 */
export function ccRootFiles() {
  const root = process.env.CC_SOURCE_DIR;
  if (!root) throw new Error('CC_SOURCE_DIR is not set: export the absolute path of a code-conductor checkout (the harness serves its pluginBridge.js and pluginTheme.css)');
  const bridge = readSource(root, BRIDGE, 'the plugin bridge script (pluginBridge.js)');
  const tokens = readSource(root, TOKENS, 'the theme tokens (themeTokens.css)');
  const theme = [
    "/* code-conductor host theme for plugin pages — docs/plugin-ui.md. Unlayered, so it wins over a plugin's @layer base fallback. */",
    '/* cc:tokens */',
    tokens,
  ].join('\n');
  return {
    '/pluginBridge.js': { type: 'application/javascript; charset=UTF-8', body: bridge },
    '/pluginTheme.css': { type: 'text/css; charset=utf-8', body: theme, noCache: true },
  };
}

/** A `fakeCc().setHost` handler: serves `files`, proxies `/plugins/<pluginId>/…` to `pluginUrl`, passes the rest on. */
export function ccHost({ pluginId = PLUGIN_ID, pluginUrl, files }) {
  const prefix = `/plugins/${pluginId}/`;
  const target = new URL(pluginUrl);
  return (req, res) => {
    const file = req.method === 'GET' ? files[req.url.split('?')[0]] : undefined;
    if (file) {
      res.writeHead(200, { 'content-type': file.type, ...(file.noCache ? { 'cache-control': 'no-cache' } : {}) });
      res.end(file.body);
      return true;
    }
    if (!req.url.startsWith(prefix)) return false;
    const up = request({
      host: target.hostname,
      port: target.port,
      method: req.method,
      path: `/${req.url.slice(prefix.length)}`,
      headers: { ...req.headers, 'x-forwarded-prefix': `/plugins/${pluginId}`, 'x-forwarded-host': req.headers.host ?? '', 'x-forwarded-proto': 'http', 'x-forwarded-for': req.socket.remoteAddress ?? '' },
    }, (upRes) => {
      res.writeHead(upRes.statusCode, upRes.headers);
      upRes.on('error', () => res.destroy());
      upRes.pipe(res);
    });
    // The page navigating away closes its response here: close the plugin side too, or every load leaves an SSE subscriber behind.
    res.on('close', () => up.destroy());
    up.on('error', () => { if (res.headersSent) res.destroy(); else { res.writeHead(502); res.end(); } });
    req.pipe(up);
    return true;
  };
}
