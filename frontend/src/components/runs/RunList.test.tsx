import { act, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { RunList } from './RunList';
import { FakeEventSource } from '@/test/fakeEventSource';
import { brief, conductors, runView, summary } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { json, refusal, stubFetch } from '@/test/stubFetch';
import { App } from '@/App';
import { resetRoute } from '@/lib/route';

let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const routes = () => ({
  'GET api/runs': { runs: [brief(), brief(undefined, { id: 'r-bbbbbbbbbb', title: 'Child', parent: { runId: 'r-0123456789', stepId: 'child' }, conductorSessionId: null, project: null, progress: { steps: 3, stepsDone: 3, phases: 1, phasesComplete: 1, stepsSkipped: 0, phasesSkipped: 0 }, status: 'done' })] },
  'GET api/protocols': { protocols: [summary()] },
  'GET api/conductors': { conductors },
});

// Invariant: the run list shows each run's progress, filters by status through the query, starts a run with the entered fields, and follows `run` events.
describe('RunList', () => {
  it('lists runs with progress, conductor, target and a sub-run badge', async () => {
    stubFetch(routes());
    render(<RunList status="active" />);
    const row = await screen.findByRole('button', { name: /Release 1\.0/ });
    expect(row.textContent).toContain('2/8 steps · 1/2 phases');
    expect(row.textContent).toContain('c0nd0001');
    expect(row.textContent).toContain('demo');
    const child = screen.getByRole('button', { name: /Child/ });
    expect(child.textContent).toContain('sub-run');
    expect(child.textContent).toContain('unassigned');
    expect(child.textContent).toContain('3/3 steps');
  });

  it('queries ?status= for the chosen filter', async () => {
    const s = stubFetch(routes());
    history.replaceState(null, '', '?view=runs&status=active');
    resetRoute();
    render(<App />);
    await screen.findByRole('button', { name: /Release 1\.0/ });
    expect(s.to('GET api/runs')[0]!.search).toBe('?status=active');
    await user.selectOptions(screen.getByLabelText('Show'), 'done');
    await settle();
    expect(s.to('GET api/runs').at(-1)!.search).toBe('?status=done');
    expect(location.search).toBe('?view=runs&status=done');
  });

  it('Start run POSTs the entered fields and opens the new run', async () => {
    const s = stubFetch({ ...routes(), 'POST api/runs': json({ run: runView() }, 201), 'GET api/runs/r-0123456789': { run: runView() } });
    render(<RunList status="active" />);
    await user.click(await screen.findByRole('button', { name: 'Start run' }));
    const dialog = await screen.findByRole('dialog');
    const form = within(dialog);
    await settle();
    await user.selectOptions(form.getByLabelText('Protocol'), 'p-0123456789');
    await user.type(form.getByLabelText('Title (optional)'), 'My run');
    await user.type(form.getByLabelText('Project (optional)'), 'demo');
    await user.selectOptions(form.getByLabelText('Conductor'), 'c0nd0001');
    await user.click(form.getByRole('button', { name: 'Start run' }));
    await settle();
    expect(s.to('POST api/runs')[0]!.body).toEqual({ protocolId: 'p-0123456789', title: 'My run', project: 'demo', conductorSessionId: 'c0nd0001' });
    expect(location.search).toBe('?view=run&id=r-0123456789');
  });

  it('shows a refusal inside the dialog, and still starts a run unassigned when conductors are unavailable', async () => {
    const s = stubFetch({
      ...routes(),
      'GET api/conductors': refusal(502, 'CONDUCTOR_UNAVAILABLE', 'cc is unreachable'),
      'POST api/runs': refusal(404, 'PROTOCOL_UNKNOWN', 'no such protocol'),
    });
    render(<RunList status="active" />);
    await user.click(await screen.findByRole('button', { name: 'Start run' }));
    const form = within(await screen.findByRole('dialog'));
    expect(await form.findByText(/cc is unreachable \(CONDUCTOR_UNAVAILABLE\)/)).toBeTruthy();
    await user.selectOptions(form.getByLabelText('Protocol'), 'p-0123456789');
    await user.click(form.getByRole('button', { name: 'Start run' }));
    expect(await form.findByText(/no such protocol \(PROTOCOL_UNKNOWN\)/)).toBeTruthy();
    expect(s.to('POST api/runs')[0]!.body).toEqual({ protocolId: 'p-0123456789' });
  });

  it('reloads on a run event', async () => {
    const s = stubFetch(routes());
    render(<RunList status="active" />);
    await screen.findByRole('button', { name: /Release 1\.0/ });
    s.set('GET api/runs', { runs: [brief(undefined, { title: 'Renamed run' })] });
    act(() => FakeEventSource.last!.emit({ type: 'run', id: 'r-0123456789' }));
    expect(await screen.findByRole('button', { name: /Renamed run/ })).toBeTruthy();
    act(() => FakeEventSource.last!.emit({ type: 'protocol', id: 'p-1' }));
    await settle();
    expect(s.to('GET api/runs')).toHaveLength(2);
  });
});

// Invariant: the phase half of a run's progress line counts skipped phases the way the step half counts skipped steps.
describe('RunList skipped counts', () => {
  it('a run whose second phase was skipped reads 1/2 phases · 1 skipped', async () => {
    stubFetch({ ...routes(), 'GET api/runs': { runs: [brief(undefined, { status: 'done', progress: { steps: 4, stepsDone: 2, stepsSkipped: 2, phases: 2, phasesComplete: 1, phasesSkipped: 1 } })] } });
    render(<RunList status="all" />);
    const row = await screen.findByRole('button', { name: /Release 1\.0/ });
    expect(row.textContent).toContain('2/4 steps · 2 skipped · 1/2 phases · 1 skipped');
  });
});
