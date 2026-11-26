import { endpoints } from './endpoints.ts';

// One shared EventSource on `api/events` per page load. It opens with the first subscriber and is
// never closed by unsubscribing: the page, not a component, owns the stream.
// Events are unnamed `data: {"type":"protocol"|"run","id":"…","deleted"?:true}` frames.
export interface ChangeEvent { type: 'protocol' | 'run'; id: string; deleted?: boolean }
export type Connection = 'connecting' | 'open' | 'error';

export const RETRY_MS = 1_000;
export const RETRY_MAX_MS = 30_000;
/** `EventSource.CLOSED`: the browser has given up on the connection. */
const CLOSED = 2;

let make: (url: string) => EventSource = (url) => new EventSource(url);
/** Test seam: replace the EventSource factory. */
export const setEventSourceFactory = (f: (url: string) => EventSource): void => { make = f; };

const handlers = new Set<(e: ChangeEvent) => void>();
const reconnects = new Set<() => void>();
const watchers = new Set<() => void>();
let connection: Connection = 'connecting';
let stream: { close: () => void } | null = null;

function setConnection(c: Connection) {
  if (c === connection) return;
  connection = c;
  watchers.forEach((w) => w());
}

/**
 * Keeps one EventSource alive. A transient error is the browser's to retry; the next `open` fires
 * `onReconnect`. An error that leaves the source CLOSED (a non-2xx answer, such as a 502 while the
 * backend restarts) is never retried by the browser, so it is reopened here after a doubling delay.
 */
function open(): { close: () => void } {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = RETRY_MS;
  let errored = false;
  let closed = false;

  function connect() {
    const s = make(endpoints.events);
    source = s;
    s.addEventListener('message', (ev) => {
      if (closed) return;
      try {
        const e = JSON.parse((ev as MessageEvent).data as string) as ChangeEvent;
        if (e && typeof e.id === 'string' && (e.type === 'protocol' || e.type === 'run')) handlers.forEach((h) => h(e));
      } catch { /* a malformed event carries nothing to act on */ }
    });
    s.addEventListener('error', () => {
      if (closed) return;
      errored = true;
      setConnection('error');
      if (s.readyState !== CLOSED) return;
      timer = setTimeout(connect, delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    });
    s.addEventListener('open', () => {
      if (closed) return;
      delay = RETRY_MS;
      setConnection('open');
      if (errored) reconnects.forEach((r) => r());
      errored = false;
    });
  }
  connect();
  return { close() { closed = true; clearTimeout(timer); source?.close(); } };
}

const ensureOpen = () => { stream ??= open(); };

export function subscribe(fn: (e: ChangeEvent) => void): () => void {
  handlers.add(fn);
  ensureOpen();
  return () => { handlers.delete(fn); };
}
export function onReconnect(fn: () => void): () => void {
  reconnects.add(fn);
  ensureOpen();
  return () => { reconnects.delete(fn); };
}

/** The stream's state, for `useSyncExternalStore`. */
export const getConnection = (): Connection => connection;
export function watchConnection(fn: () => void): () => void {
  watchers.add(fn);
  ensureOpen();
  return () => { watchers.delete(fn); };
}

/** Test isolation: close the stream and forget every handler. */
export function resetSse(): void {
  stream?.close();
  stream = null;
  connection = 'connecting';
  handlers.clear();
  reconnects.clear();
  watchers.clear();
}
