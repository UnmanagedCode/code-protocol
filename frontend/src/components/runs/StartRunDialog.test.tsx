import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { StartRunDialog } from './StartRunDialog';
import { conductors, runView, summary } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { json, refusal, stubFetch } from '@/test/stubFetch';

let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const WITH = summary(undefined, { id: 'p-bbbbbbbbbb', name: 'With params', params: [{ id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' }] });
const open = async (extra: Record<string, unknown> = {}) => {
  const s = stubFetch({ 'GET api/protocols': { protocols: [summary(), WITH] }, 'GET api/conductors': { conductors }, ...extra } as never);
  render(<StartRunDialog open onClose={() => {}} />);
  await screen.findByRole('option', { name: 'With params' });
  return s;
};
const start = () => user.click(screen.getByRole('button', { name: 'Start run' }));

// Invariant: the dialog asks for exactly the chosen protocol's params, sends them as `params`, and shows the server's refusal of one at its field.
describe('StartRunDialog params', () => {
  it('a protocol with params renders a labelled input per param and submits their values', async () => {
    const s = await open({ 'POST api/runs': json({ run: runView() }, 201) });
    await user.selectOptions(screen.getByLabelText('Protocol'), 'p-bbbbbbbbbb');
    await user.type(screen.getByLabelText('Ticket (ticket)'), ' AB-1');
    await start();
    await settle();
    expect(s.to('POST api/runs')[0]!.body).toEqual({ protocolId: 'p-bbbbbbbbbb', params: { ticket: ' AB-1' } });
  });

  it('a protocol without params sends no params key and shows no param inputs', async () => {
    const s = await open({ 'POST api/runs': json({ run: runView() }, 201) });
    await user.selectOptions(screen.getByLabelText('Protocol'), 'p-0123456789');
    expect(screen.queryByLabelText(/\(ticket\)/)).toBeNull();
    await start();
    await settle();
    expect(s.to('POST api/runs')[0]!.body).toEqual({ protocolId: 'p-0123456789' });
  });

  it('a refused param shows its message at that field', async () => {
    await open({ 'POST api/runs': refusal(400, 'INVALID_ARGUMENT', "param 'ticket' does not match its pattern", { param: 'ticket', reason: 'mismatch', pattern: '[A-Z]+-[0-9]+' }) });
    await user.selectOptions(screen.getByLabelText('Protocol'), 'p-bbbbbbbbbb');
    await user.type(screen.getByLabelText('Ticket (ticket)'), 'nope');
    await start();
    await settle();
    const field = screen.getByLabelText('Ticket (ticket)').parentElement!;
    expect(field.textContent).toContain("param 'ticket' does not match its pattern");
  });
});
