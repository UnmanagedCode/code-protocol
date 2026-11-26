/* eslint-disable @typescript-eslint/no-explicit-any */
import { vi } from 'vitest';

type Responder = Response | ((url: URL, body: any) => unknown) | Record<string, unknown> | unknown[];
export interface Call { method: string; path: string; search: string; body: unknown }

export const json = (body: unknown, status = 200): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
/** A backend refusal `{error, code, details?}`. */
export const refusal = (status: number, code: string, error: string, details?: unknown): Response => json({ error, code, ...(details === undefined ? {} : { details }) }, status);

/**
 * Stubs global fetch with a route table keyed "METHOD path" (no leading slash, no query). A responder is
 * a Response, a plain value (sent as 200 JSON) or a function of (url, body). Responders may be replaced
 * with `set`. An unmatched request fails loudly.
 */
export function stubFetch(routes: Record<string, Responder>) {
  const table = new Map<string, Responder>(Object.entries(routes));
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x/');
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const path = url.pathname.replace(/^\//, '');
    calls.push({ method, path, search: url.search, body });
    const key = `${method} ${path}`;
    if (!table.has(key)) throw new Error(`unstubbed request: ${key}${url.search}`);
    const r = table.get(key);
    const out = typeof r === 'function' ? await (r as (u: URL, b: unknown) => unknown)(url, body) : r;
    return out instanceof Response ? out : json(out);
  });
  vi.stubGlobal('fetch', fn);
  return {
    fn,
    calls,
    set(key: string, r: Responder) { table.set(key, r); },
    /** The calls to "METHOD path". */
    to: (key: string) => calls.filter((c) => `${c.method} ${c.path}` === key),
  };
}
