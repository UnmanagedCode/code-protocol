import type { RunStatusFilter } from './endpoints.ts';

// Routes live in the query string and change through history.replaceState only: the page is
// embedded in cc, so a history entry here would be the host's back-button stop.
export type Route =
  | { view: 'protocols' }
  | { view: 'protocol'; id: string }
  | { view: 'runs'; status: RunStatusFilter }
  | { view: 'run'; id: string; step?: string };

const STATUSES: readonly RunStatusFilter[] = ['active', 'done', 'all'];

export function parse(search: string): Route {
  const q = new URLSearchParams(search);
  const id = q.get('id');
  switch (q.get('view')) {
    case 'protocol': return id ? { view: 'protocol', id } : { view: 'protocols' };
    case 'runs': {
      const s = q.get('status') as RunStatusFilter | null;
      return { view: 'runs', status: s && STATUSES.includes(s) ? s : 'active' };
    }
    case 'run': {
      const step = q.get('step');
      return id ? { view: 'run', id, ...(step ? { step } : {}) } : { view: 'runs', status: 'active' };
    }
    default: return { view: 'protocols' };
  }
}

export function toSearch(r: Route): string {
  const q = new URLSearchParams({ view: r.view });
  if (r.view === 'protocol' || r.view === 'run') q.set('id', r.id);
  if (r.view === 'runs') q.set('status', r.status);
  if (r.view === 'run' && r.step) q.set('step', r.step);
  return `?${q}`;
}

let current: Route = parse(globalThis.location?.search ?? '');
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const getRoute = (): Route => current;

/** Shows `r`: replaces the URL's query (no history entry) and tells every subscriber. */
export function navigate(r: Route): void {
  current = r;
  history.replaceState(history.state, '', toSearch(r));
  notify();
}
// An editor with unsaved edits registers a guard; `go` asks it before leaving. It returns true when
// it has taken over the navigation (it will call `navigate` itself once the user confirms).
let guard: ((to: Route) => boolean) | null = null;
export function setLeaveGuard(g: ((to: Route) => boolean) | null): void { guard = g; }
/** Navigation initiated by the user inside the app: subject to the leave guard. */
export function go(r: Route): void {
  if (guard?.(r)) return;
  navigate(r);
}

export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// Back/forward of the host's own entries: re-read the query.
globalThis.addEventListener?.('popstate', () => { current = parse(location.search); notify(); });

/** Test isolation: re-read the query. */
export function resetRoute(): void { current = parse(location.search); guard = null; }
