import { describe, expect, it, vi } from 'vitest';
import { api, ApiError, send } from './api.ts';
import { json, refusal, stubFetch } from '../test/stubFetch';

// Invariant: a request never reaches cc's API; a non-2xx answer is an ApiError carrying status, code and details; a network failure is status 0.
describe('api', () => {
  it('refuses a root-relative path before any request is made', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(api('/api/protocols')).rejects.toThrow(/root-relative/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns the parsed body of a 2xx answer and sends a JSON body with its content type', async () => {
    const s = stubFetch({ 'POST api/x': (_u, body) => ({ echoed: body }) });
    await expect(send('POST', 'api/x', { a: 1 })).resolves.toEqual({ echoed: { a: 1 } });
    expect(s.fn.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
  });

  it('turns a refusal into ApiError{status, code, details, body}', async () => {
    stubFetch({ 'PUT api/p': refusal(409, 'REVISION_CONFLICT', 'stale', { revision: 4 }) });
    const e = await api('api/p', { method: 'PUT', body: {} }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: 'REVISION_CONFLICT', message: 'stale', details: { revision: 4 } });
    expect((e as ApiError).body).toEqual({ error: 'stale', code: 'REVISION_CONFLICT', details: { revision: 4 } });
  });

  it('reports a non-JSON failure by its status, and a network failure as status 0', async () => {
    stubFetch({ 'GET api/a': new Response('<html>', { status: 502 }) });
    await expect(api('api/a')).rejects.toMatchObject({ status: 502, message: 'HTTP 502', code: undefined });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(api('api/a')).rejects.toMatchObject({ status: 0, message: 'Failed to fetch' });
  });

  it('accepts an empty 204', async () => {
    stubFetch({ 'DELETE api/p': json(null, 204) });
    await expect(send('DELETE', 'api/p')).resolves.toBeUndefined();
  });
});
