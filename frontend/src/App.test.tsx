import { act, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import { resetRoute } from '@/lib/route';
import { render, settle, world } from './test/render';
import { stubFetch } from './test/stubFetch';

beforeEach(() => { world(); });

// Invariant: the page has exactly one <h1>, "Code Protocol", and the visible view follows the query route on load and on popstate.
describe('App', () => {
  it('renders exactly one h1 with the text "Code Protocol"', async () => {
    stubFetch({ 'GET api/protocols': { protocols: [] } });
    const { container } = render(<App />);
    await settle();
    const h1 = container.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0]!.textContent).toBe('Code Protocol');
  });

  it('shows the view named by the query on load, and follows popstate', async () => {
    history.replaceState(null, '', '?view=runs&status=done');
    resetRoute();
    const s = stubFetch({ 'GET api/protocols': { protocols: [] }, 'GET api/runs': { runs: [] } });
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Runs' })).toBeTruthy();
    expect(s.to('GET api/runs')[0]!.search).toBe('?status=done');
    expect(screen.getByRole('button', { name: 'Runs' }).getAttribute('aria-current')).toBe('page');

    history.replaceState(null, '', '?view=protocols');
    act(() => { window.dispatchEvent(new PopStateEvent('popstate')); });
    expect(await screen.findByRole('heading', { name: 'Protocols' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Protocols' }).getAttribute('aria-current')).toBe('page');
  });

  it('navigates between sections without adding history entries', async () => {
    stubFetch({ 'GET api/protocols': { protocols: [] }, 'GET api/runs': { runs: [] } });
    const { user } = world();
    render(<App />);
    const before = history.length;
    await user.click(screen.getByRole('button', { name: 'Runs' }));
    expect(await screen.findByRole('heading', { name: 'Runs' })).toBeTruthy();
    expect(location.search).toBe('?view=runs&status=active');
    expect(history.length).toBe(before);
  });
});
