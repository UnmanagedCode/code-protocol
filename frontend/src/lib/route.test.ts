import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRoute, navigate, parse, subscribe, toSearch, type Route } from './route.ts';

const routes: Route[] = [
  { view: 'protocols' },
  { view: 'protocol', id: 'new' },
  { view: 'protocol', id: 'p-0123456789' },
  { view: 'runs', status: 'done' },
  { view: 'run', id: 'r-0123456789' },
  { view: 'run', id: 'r-0123456789', step: 'design' },
];

afterEach(() => { vi.restoreAllMocks(); });

// Invariant: navigation adds no history entry (replaceState only) and parse/serialize round-trip.
describe('route', () => {
  it.each(routes)('round-trips %j', (r) => {
    expect(parse(toSearch(r))).toEqual(r);
  });

  it('defaults an unknown or incomplete query', () => {
    expect(parse('')).toEqual({ view: 'protocols' });
    expect(parse('?view=nope')).toEqual({ view: 'protocols' });
    expect(parse('?view=protocol')).toEqual({ view: 'protocols' });
    expect(parse('?view=runs&status=bogus')).toEqual({ view: 'runs', status: 'active' });
    expect(parse('?view=run')).toEqual({ view: 'runs', status: 'active' });
  });

  it('navigates by replaceState: the history length is unchanged, pushState is never called', () => {
    const push = vi.spyOn(history, 'pushState');
    const before = history.length;
    const seen = vi.fn();
    const off = subscribe(seen);
    for (const r of routes) navigate(r);
    expect(history.length).toBe(before);
    expect(push).not.toHaveBeenCalled();
    expect(location.search).toBe(toSearch(routes.at(-1)!));
    expect(getRoute()).toEqual(routes.at(-1));
    expect(seen).toHaveBeenCalledTimes(routes.length);
    off();
  });

  it('re-reads the query on popstate', () => {
    const seen = vi.fn();
    const off = subscribe(seen);
    history.replaceState(null, '', '?view=runs&status=all');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(getRoute()).toEqual({ view: 'runs', status: 'all' });
    expect(seen).toHaveBeenCalled();
    off();
  });
});
