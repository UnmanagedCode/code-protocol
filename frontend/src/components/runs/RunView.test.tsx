import { act, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { RunDetail } from './RunView';
import { FakeEventSource } from '@/test/fakeEventSource';
import { conductors, decisionRun, runView } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { stubFetch } from '@/test/stubFetch';

const ID = 'r-0123456789';
let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const open = async (stepId?: string, run = runView()) => {
  const s = stubFetch({ [`GET api/runs/${ID}`]: { run }, 'GET api/conductors': { conductors } });
  render(<RunDetail id={ID} stepId={stepId} />);
  await screen.findByRole('heading', { name: 'Release 1.0' });
  return s;
};
const panel = () => screen.getByRole('complementary', { name: 'Step details' });
const emit = (e: object) => act(() => { FakeEventSource.last!.emit(e); });

// Invariant: a run shows each phase's locked/active/complete state, marks locked steps, and its step panel shows every kind of evidence as text.
describe('RunDetail', () => {
  it('shows each phase as locked, active or complete, and marks locked steps and unmet dependencies', async () => {
    const run = runView();
    run.phases[0]!.status = 'complete';
    await open(undefined, run);
    const chips = within(screen.getByRole('list', { name: 'Phase progress' }));
    expect(chips.getByText('Build').closest('li')!.getAttribute('data-phase-status')).toBe('complete');
    expect(chips.getByText('Ship').closest('li')!.getAttribute('data-phase-status')).toBe('locked');
    expect(chips.getByText('Build').closest('li')!.textContent).toContain('2/4');
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!;
    expect(card('approve').getAttribute('data-locked')).toBe('true');
    expect(card('approve').textContent).toContain('locked');
    expect(card('design').getAttribute('data-locked')).toBeNull();
    expect(card('tests').textContent).toContain('waiting on: implement');
    expect(card('implement').textContent).not.toContain('waiting on');
  });

  it('shows an active phase and the run header: title, status, protocol, target, conductor', async () => {
    await open();
    expect(within(screen.getByRole('list', { name: 'Phase progress' })).getByText('Build').closest('li')!.getAttribute('data-phase-status')).toBe('active');
    expect(screen.getByText(/Release · demo · 2\/8 steps/)).toBeTruthy();
    expect(await screen.findByText('c0nd0001')).toBeTruthy();
  });

  it('shows the run’s parameters with label, id and value, and nothing when it has none', async () => {
    const run = runView();
    run.params = [{ id: 'ticket', label: 'Ticket', value: 'AB-12' }];
    await open(undefined, run);
    const dl = document.querySelector('dl[aria-label="Parameters"]')!;
    expect(dl.textContent).toContain('Ticket');
    expect(dl.textContent).toContain('ticket');
    expect(dl.textContent).toContain('AB-12');
  });

  it('shows no Parameters block when the run has none', async () => {
    await open(undefined, runView());
    expect(document.querySelector('dl[aria-label="Parameters"]')).toBeNull();
  });

  it('selecting a step puts it in the query and opens its panel', async () => {
    await open();
    await user.click(document.querySelector('[data-step-id="implement"]')!);
    expect(location.search).toBe(`?view=run&id=${ID}&step=implement`);
  });

  it('shows a pending submission with its proof and artifacts: a file with its snapshot, and content', async () => {
    await open('implement');
    const sub = within(within(panel()).getByRole('region', { name: 'Pending submission' }));
    expect(sub.getByText('All good, see the diff')).toBeTruthy();
    expect(sub.getByText(/demo\/wt : src\/app\.ts/).textContent).toContain('L3-9');
    expect(sub.getByText('const x = 1;')).toBeTruthy();
    expect(sub.getByText('(truncated)')).toBeTruthy();
    expect(sub.getByText('Release notes')).toBeTruthy();
    expect(sub.getByText('Fixed things').tagName).toBe('PRE');
    expect(sub.getByText(/submitted by worker w0rker0a/)).toBeTruthy();
  });

  it('shows a done step\u2019s sign-off (where an accepted submission lives), last cleared (event and by), the dropped-entries notice and every trail entry kind', async () => {
    await open('design');
    const p = within(panel());
    expect(p.getByRole('region', { name: 'Sign-off' }).textContent).toContain('accepted by conductor c0nd0001');
    expect(p.queryByRole('region', { name: 'Pending submission' })).toBeNull();
    const cleared = p.getByRole('region', { name: 'Last cleared' });
    expect(cleared.textContent).toMatch(/reopened at .* by human/);
    expect(within(cleared).getByText('Older proof')).toBeTruthy();
    expect(p.getByText('4 older entries were dropped')).toBeTruthy();
    const trail = within(p.getByRole('region', { name: 'Trail' }));
    const events = trail.getAllByRole('listitem').map((li) => li.querySelector('[data-slot=badge]')!.textContent);
    expect(events).toEqual(['submitted', 'rejected', 'reopened', 'check-finished', 'notify-failed', 'something-new', 'attested', 'child-run-started']);
    expect(trail.getAllByText(/All good/)).toHaveLength(2);
    expect(trail.getAllByText(/\(8 chars\)/)).toHaveLength(2);
    expect(trail.getByText(/reason: Found a bug/)).toBeTruthy();
    expect(trail.getByText(/cascade from:/).textContent).toContain('implement');
    expect(trail.getByText(/A human signed off · 3 attempts · cc unreachable/)).toBeTruthy();
    expect(trail.getByText('check passed · exit 0')).toBeTruthy();
    expect(trail.getByText(/child run:/).textContent).toContain('r-aaaaaaaaaa');
    expect(trail.getByText(/note: Looks right/)).toBeTruthy();
  });

  it('shows a human sign-off with its content artifact', async () => {
    await open('release');
    const so = within(within(panel()).getByRole('region', { name: 'Sign-off' }));
    expect(so.getByText('Signed off by me')).toBeTruthy();
    expect(so.getByText('Sign-off note')).toBeTruthy();
    expect(so.getByText(/accepted by human/)).toBeTruthy();
  });

  it('shows each checklist item with its own submission and last cleared', async () => {
    await open('review');
    const p = within(panel());
    const one = within(document.querySelector<HTMLElement>('[data-item-id="one"]')!);
    expect(one.getByText('Item one proof')).toBeTruthy();
    expect(one.getByText('accepted')).toBeTruthy();
    const two = within(document.querySelector<HTMLElement>('[data-item-id="two"]')!);
    expect(two.getByText('Item two old proof')).toBeTruthy();
    expect(two.getByRole('region', { name: 'Last cleared for two' }).textContent).toMatch(/rejected at .* by conductor c0nd0001/);
    expect(p.getAllByRole('region', { name: /Submission for/ })).toHaveLength(1);
  });

  it('shows quorum tallies, objections and attestations', async () => {
    await open('vote');
    const q = within(within(panel()).getByRole('region', { name: 'Quorum' }));
    expect(q.getByText('1/2 approvals of 3 · 1 objection')).toBeTruthy();
    expect(q.getByText(/worker w0rker0a · approve — Looks right/)).toBeTruthy();
    expect(q.getByText(/worker w0rker0b · object/)).toBeTruthy();
  });

  it('shows a command check: status, exit, command, target, tails with truncation and sizes', async () => {
    await open('tests');
    const c = within(within(panel()).getByRole('region', { name: 'Check result' }));
    expect(c.getByText('passed')).toBeTruthy();
    expect(c.getByText('exit 0')).toBeTruthy();
    expect(c.getByText('npm test').tagName).toBe('PRE');
    expect(c.getByText('ok 1 - works').className).toContain('max-h-64');
    expect(c.getByText('warn: deprecated')).toBeTruthy();
    expect(c.getByText(/stdout · 2\.0 KiB · truncated/)).toBeTruthy();
    expect(c.getByText(/stderr · 16 B$/)).toBeTruthy();
    expect(c.getByText(/target demo/)).toBeTruthy();
  });

  it('links a sub-protocol step to its child run', async () => {
    await open('child');
    expect(within(panel()).getByText('r-aaaaaaaaaa')).toBeTruthy();
    await user.click(within(panel()).getByRole('button', { name: 'Open child run' }));
    expect(location.search).toBe('?view=run&id=r-aaaaaaaaaa');
  });

  it('shows the pending proof of a locked step as it is, with its dependencies and their state', async () => {
    await open('implement');
    expect(within(panel()).getByText(/depends on/).textContent).toContain('design — done');
  });

  it('reloads without user action when its own run, its parent, or a child run changes, and not for others', async () => {
    const run = runView();
    run.parent = { runId: 'r-parent0000', stepId: 'sub' };
    const s = await open(undefined, run);
    const gets = () => s.to(`GET api/runs/${ID}`).length;
    expect(gets()).toBe(1);
    const changed = runView();
    changed.title = 'Renamed run';
    changed.parent = run.parent;
    s.set(`GET api/runs/${ID}`, { run: changed });
    await emit({ type: 'run', id: ID });
    expect(await screen.findByRole('heading', { name: 'Renamed run' })).toBeTruthy();
    await emit({ type: 'run', id: 'r-parent0000' });
    await emit({ type: 'run', id: 'r-aaaaaaaaaa' });
    await settle();
    expect(gets()).toBe(4);
    await emit({ type: 'run', id: 'r-unrelated0' });
    await emit({ type: 'protocol', id: ID });
    await settle();
    expect(gets()).toBe(4);
  });

  it('says so when the run is deleted', async () => {
    await open();
    await emit({ type: 'run', id: ID, deleted: true });
    expect(await screen.findByText('This run was deleted')).toBeTruthy();
  });

  it('links a child run to its parent run', async () => {
    const run = runView();
    run.parent = { runId: 'r-parent0000', stepId: 'sub' };
    await open(undefined, run);
    await user.click(screen.getByRole('button', { name: /Parent run/ }));
    expect(location.search).toBe('?view=run&id=r-parent0000');
  });
});

// Invariant: a decision's branches are columns; once it is decided the other branch (and a phase on it) reads skipped
// with the reason, and before it is decided every branch reads pending.
describe('RunDetail branches', () => {
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!;
  const columnStates = () => {
    const group = screen.getByRole('group', { name: 'Branch: Choose' });
    return ['a', 'b'].map((o) => group.querySelector(`[data-option-id="${o}"]`)!.getAttribute('data-column-state'));
  };

  it('a decided run greys the other branch with the reason, marks the chosen column, and skips the phase on the other option', async () => {
    await open(undefined, decisionRun('a'));
    const group = screen.getByRole('group', { name: 'Branch: Choose' });
    expect(within(group).getByRole('button', { name: /Alpha step/ })).toBeTruthy();
    expect(within(group).getByRole('button', { name: /Beta step/ })).toBeTruthy();
    expect(card('beta-step').getAttribute('data-status')).toBe('skipped');
    expect(card('beta-step').textContent).toContain('not applicable: Choose chose Alpha');
    expect(card('alpha-step').getAttribute('data-status')).toBe('open');
    expect(columnStates()).toEqual(['chosen', 'skipped']);
    const late = screen.getByRole('region', { name: 'Phase: Late' });
    expect(late.getAttribute('data-phase-status')).toBe('skipped');
    expect(late.textContent).toContain('not applicable: Choose chose Alpha');
    expect(screen.getByText(/1\/5 steps · 2 skipped/)).toBeTruthy();
    const chips = within(screen.getByRole('list', { name: 'Phase progress' }));
    expect(chips.getByText('Build').closest('li')!.textContent).toContain('2/4');
    expect(chips.getByText('Late').closest('li')!.getAttribute('data-phase-status')).toBe('skipped');
  });

  it('before the decision every column is pending and the branch steps wait on it', async () => {
    await open(undefined, decisionRun(null));
    expect(columnStates()).toEqual(['pending', 'pending']);
    expect(card('alpha-step').getAttribute('data-status')).toBe('pending');
    expect(card('alpha-step').textContent).toContain('waiting on decision: Choose');
    expect(screen.getByRole('region', { name: 'Phase: Late' }).getAttribute('data-phase-status')).toBe('locked');
  });
});

// Invariant: a run whose branch has no fitting column order still shows, per option, whether it was chosen or skipped,
// as a plain list without the editor's warning.
describe('RunDetail conflicting branch', () => {
  it('lists the cells and marks each option chosen or skipped, with no warning', async () => {
    const run = decisionRun('a');
    const [choose, alpha, beta, after] = run.phases[0]!.steps;
    choose!.decision!.options.push({ id: 'c', label: 'Gamma' });
    alpha!.when = { step: 'choose', options: ['a', 'b'] };
    beta!.when = { step: 'choose', options: ['b', 'c'] };
    after!.when = { step: 'choose', options: ['c', 'a'] };
    await open(undefined, run);
    const group = screen.getByRole('group', { name: 'Branch: Choose' });
    expect(within(group).queryByRole('status')).toBeNull();
    expect(['a', 'b', 'c'].map((o) => group.querySelector(`[data-option-id="${o}"]`)!.getAttribute('data-column-state'))).toEqual(['chosen', 'skipped', 'skipped']);
    for (const id of ['alpha-step', 'beta-step', 'after']) expect(group.querySelector(`[data-step-id="${id}"]`)).toBeTruthy();
    expect(group.textContent).toContain('on Beta, Gamma');
  });
});
