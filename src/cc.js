import { CodedError } from './errors.js';
import { CC_TIMEOUT_MS } from './limits.js';

// The cc routes this plugin calls (docs/protocol.md → "cc routes used"). Base URLs
// are read from `env` on every call; an unreachable cc throws CONDUCTOR_UNAVAILABLE.
export function createCc({ env = process.env, log = console } = {}) {
  async function ccFetch(name, path, { method = 'GET', body, timeoutMs = CC_TIMEOUT_MS } = {}) {
    const root = env[name];
    if (!root) throw new CodedError('CONDUCTOR_UNAVAILABLE', `${name} is not set: run inside code-conductor`);
    const route = `${method} ${path}`;
    let res;
    let text;
    try {
      res = await fetch(root + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (err) {
      log.warn(`code-protocol: cc ${route} failed: ${err.message}`);
      throw new CodedError('CONDUCTOR_UNAVAILABLE', `code-conductor ${route}: ${err.message}`);
    }
    let json;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, json };
  }

  return {
    // POST /api/exec. Resolves {status, json} whatever cc answered; the caller maps
    // refusals. `timeoutMs` is the fetch deadline, not the command's.
    exec(body, { timeoutMs }) {
      return ccFetch('CONDUCTOR_URL', '/api/exec', { method: 'POST', body, timeoutMs });
    },

    // GET /api/instances: every session row.
    async instances() {
      const r = await ccFetch('CONDUCTOR_URL', '/api/instances');
      if (r.status !== 200 || !Array.isArray(r.json)) throw new CodedError('CONDUCTOR_UNAVAILABLE', `GET /api/instances answered ${r.status}`);
      return r.json;
    },

    // send_prompt through cc's anonymous REST alias. Resolves {delivered:true} or
    // {delivered:false, code, reason}; never throws.
    async sendPrompt(sessionId, text) {
      let r;
      try { r = await ccFetch('CONDUCTOR_MCP_URL', '/tools/send_prompt', { method: 'POST', body: { sessionId, text } }); }
      catch (e) { return { delivered: false, code: e.code ?? 'CONDUCTOR_UNAVAILABLE', reason: e.message }; }
      const j = r.json && typeof r.json === 'object' ? r.json : {};
      if (r.status === 200 && j.ok !== false && !('code' in j) && !('error' in j)) return { delivered: true };
      return { delivered: false, code: j.code ?? `HTTP_${r.status}`, reason: j.reason ?? j.error ?? null };
    },
  };
}
