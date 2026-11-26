// The one place the UI calls fetch. Every path is relative: the page's origin is
// code-conductor's when embedded, so a `/`-led path would reach cc's API.

/** A failed request: the HTTP status (0 for a network failure), the backend's refusal and its whole parsed body. */
export class ApiError extends Error {
  status: number;
  code: string | undefined;
  details: unknown;
  body: unknown;
  constructor(status: number, message: string, code?: string, details?: unknown, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.body = body;
  }
}

export interface ApiInit {
  method?: string;
  /** Sent as JSON. */
  body?: unknown;
}

/** A JSON request to this plugin's backend. A non-2xx answer throws `ApiError`. */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  if (path.startsWith('/')) throw new Error(`api('${path}'): root-relative, so it would reach cc, not this plugin`);
  const request: RequestInit = { method: init.method ?? 'GET' };
  if (init.body !== undefined) {
    request.headers = { 'content-type': 'application/json' };
    request.body = JSON.stringify(init.body);
  }
  let res: Response;
  try {
    res = await globalThis.fetch(path, request);
  } catch (e) {
    throw new ApiError(0, e instanceof Error ? e.message : String(e));
  }
  const text = await res.text();
  let body: unknown;
  try { body = JSON.parse(text); } catch { body = undefined; }
  if (!res.ok) {
    const b = (body ?? {}) as { error?: unknown; code?: unknown; details?: unknown };
    throw new ApiError(res.status, typeof b.error === 'string' ? b.error : `HTTP ${res.status}`, typeof b.code === 'string' ? b.code : undefined, b.details, body);
  }
  // A 204 carries no body: that is a success with nothing to read.
  if (body === undefined && res.status !== 204) throw new ApiError(res.status, `non-JSON ${res.status}`);
  return body as T;
}

/** A mutating request: JSON body, JSON answer. */
export const send = <T>(method: string, path: string, body?: unknown): Promise<T> => api<T>(path, { method, body: body ?? (method === 'POST' || method === 'PUT' || method === 'PATCH' ? {} : undefined) });
