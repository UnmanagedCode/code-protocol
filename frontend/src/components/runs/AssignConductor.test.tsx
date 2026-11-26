import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AssignConductor } from './AssignConductor';
import { brief, conductors } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { refusal, stubFetch } from '@/test/stubFetch';

const RUN = 'api/runs/r-0123456789';
let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

// Invariant: assigning PATCHes {conductorSessionId}, unassigning sends null; live conductors are listed and a non-live current id is still shown; a refusal is surfaced.
describe('AssignConductor', () => {
  const setup = async (run = brief(), extra: Record<string, unknown> = {}) => {
    const s = stubFetch({ 'GET api/conductors': { conductors }, [`PATCH ${RUN}`]: { run }, ...extra } as never);
    const onChanged = vi.fn(async () => {});
    render(<AssignConductor run={run} onChanged={onChanged} />);
    await settle();
    return { s, onChanged };
  };

  it('lists the live conductors and assigns the chosen one', async () => {
    const { s, onChanged } = await setup();
    const select = screen.getByLabelText('Assign conductor') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Assign…', 'Conductor · c0nd0001 · idle', 'Other · c0nd0002 · busy']);
    await user.selectOptions(select, 'c0nd0002');
    await settle();
    expect(s.to(`PATCH ${RUN}`)[0]!.body).toEqual({ conductorSessionId: 'c0nd0002' });
    expect(onChanged).toHaveBeenCalled();
  });

  it('unassigns with null, and offers no unassign when nothing is assigned', async () => {
    const { s } = await setup();
    await user.click(screen.getByRole('button', { name: 'Unassign' }));
    await settle();
    expect(s.to(`PATCH ${RUN}`)[0]!.body).toEqual({ conductorSessionId: null });
    document.body.innerHTML = '';
    await setup(brief(undefined, { conductorSessionId: null }));
    expect(screen.getByText('unassigned')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Unassign' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a current assignment that is not live as "<id> (not live)"', async () => {
    await setup(brief(undefined, { conductorSessionId: 'gone0001' }));
    expect(screen.getByText('gone0001 (not live)')).toBeTruthy();
    expect(screen.queryByText('c0nd0001')).toBeNull();
  });

  it('shows CONDUCTOR_UNAVAILABLE from the assignment as text', async () => {
    await setup(brief(), { [`PATCH ${RUN}`]: refusal(502, 'CONDUCTOR_UNAVAILABLE', 'cc is unreachable') });
    await user.selectOptions(screen.getByLabelText('Assign conductor'), 'c0nd0002');
    expect(await screen.findByText('cc is unreachable (CONDUCTOR_UNAVAILABLE)')).toBeTruthy();
  });

  it('shows CONDUCTOR_UNAVAILABLE from the conductor list as text', async () => {
    await setup(brief(), { 'GET api/conductors': refusal(502, 'CONDUCTOR_UNAVAILABLE', 'cc is unreachable') });
    expect(within(document.body).getByText('cc is unreachable (CONDUCTOR_UNAVAILABLE)')).toBeTruthy();
  });

  it('labels a conductor whose displayLabel and status are null', async () => {
    await setup(brief(), { 'GET api/conductors': { conductors: [{ sessionId: 'c0nd0003', displayLabel: null, status: null }] } });
    const select = screen.getByLabelText('Assign conductor') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Assign…', 'Conductor · c0nd0003 · unknown']);
  });

  it('notes that a child run’s assignment applies to the whole run tree', async () => {
    await setup(brief(undefined, { parent: { runId: 'r-parent0000', stepId: 'sub' } }));
    expect(screen.getByText(/applies to the whole run tree/)).toBeTruthy();
  });
});
