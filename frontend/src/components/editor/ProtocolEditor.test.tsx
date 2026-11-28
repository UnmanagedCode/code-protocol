import { act, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ProtocolEditor } from './ProtocolEditor';
import { ProtocolList } from './ProtocolList';
import { FakeEventSource } from '@/test/fakeEventSource';
import { protocol, summary } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { json, refusal, stubFetch } from '@/test/stubFetch';
import { toBody, newDraft } from '@/lib/draft';

const ID = 'p-0123456789';
const emit = (e: object) => act(() => { FakeEventSource.last!.emit(e); });
let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const open = async (routes: Record<string, unknown> = {}) => {
  const s = stubFetch({ [`GET api/protocols/${ID}`]: { protocol: protocol() }, 'GET api/protocols': { protocols: [summary(), summary(undefined, { id: 'p-bbbbbbbbbb', name: 'Other' })] }, ...routes } as never);
  render(<ProtocolEditor id={ID} />);
  await screen.findByRole('region', { name: /Phase: Build/ }).catch(() => null);
  await screen.findByLabelText('Name');
  return s;
};
const phaseOf = (title: string) => screen.getByRole('region', { name: `Phase: ${title}` });
const stepIds = (section: HTMLElement) => [...section.querySelectorAll<HTMLElement>('[data-step-id]')].map((e) => e.dataset.stepId);
const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement;
const save = () => user.click(screen.getByRole('button', { name: 'Save' }));

// Invariant: phases are columns holding their steps as cards; each type shows exactly its own fields.
describe('the board and the step form', () => {
  it('renders each phase as a column (a section labelled by the phase) holding its steps as cards', async () => {
    await open();
    expect(stepIds(phaseOf('Build'))).toEqual(['design', 'implement', 'tests']);
    expect(stepIds(phaseOf('Ship'))).toEqual(['approve', 'checklist']);
    expect(within(phaseOf('Build')).getByRole('button', { name: /Implement/ }).textContent).toContain('depends on: design');
  });

  const TYPE_LABELS = ['Checklist items', 'Shell command', 'Project (optional)', 'Worktree (optional)', 'Timeout (seconds, optional)', 'Approvals required', 'Attesters (of)', 'Sub-protocol', 'Question', 'Decided by', 'Options'];
  const ARTIFACTS = 'Proof must include artifacts';
  it.each([
    ['freeform', [], true],
    ['human', [], true],
    ['checklist', ['Checklist items'], true],
    ['command', ['Shell command', 'Project (optional)', 'Worktree (optional)', 'Timeout (seconds, optional)'], false],
    ['quorum', ['Approvals required', 'Attesters (of)'], true],
    ['subprotocol', ['Sub-protocol'], false],
    ['decision', ['Question', 'Decided by', 'Options'], true],
  ])('a %s step shows exactly its own type fields', async (type, labels, artifacts) => {
    await open();
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /Design/ }));
    const form = screen.getByRole('form', { name: /Step:/ });
    await user.selectOptions(within(form).getByLabelText('Type'), type);
    const present = [...form.querySelectorAll('label')].map((l) => l.textContent);
    const shown = [...TYPE_LABELS, ARTIFACTS].filter((l) => present.includes(l));
    expect(shown.sort()).toEqual([...labels, ...(artifacts ? [ARTIFACTS] : [])].sort());
  });

  it('lists every protocol but the one being edited as sub-protocol choices', async () => {
    await open();
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /Design/ }));
    await user.selectOptions(screen.getByLabelText('Type'), 'subprotocol');
    const select = (await screen.findByLabelText('Sub-protocol')) as HTMLSelectElement;
    await settle();
    expect([...select.options].map((o) => o.value)).toEqual(['', 'p-bbbbbbbbbb']);
  });

  it('adds dependencies from the Depends on checkboxes and shows them on the card', async () => {
    await open();
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /Design/ }));
    const form = screen.getByRole('form', { name: /Step:/ });
    await user.click(within(form).getByRole('checkbox', { name: /Tests/ }));
    expect(within(phaseOf('Build')).getByRole('button', { name: /Design/ }).textContent).toContain('depends on: tests');
  });

  it('keeps the form open on a step while its id is renamed, and updates the dependents', async () => {
    await open();
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /Design/ }));
    const id = screen.getByLabelText('Step id');
    await user.clear(id);
    expect(within(phaseOf('Build')).getByRole('button', { name: /Design/ })).toBeTruthy();
    await user.type(id, 'z');
    expect((screen.getByLabelText('Step id') as HTMLInputElement).value).toBe('z');
    expect(within(phaseOf('Build')).getByRole('button', { name: /Implement/ }).textContent).toContain('depends on: z');
  });
});

describe('saving', () => {
  it('PUTs the loaded revision with name, description and phases, and shows the new revision', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { revision: 4, name: 'Release v2' }) } });
    await user.type(nameInput(), ' v2');
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 4, name: 'Release v2' }) });
    await save();
    await settle();
    const put = s.to(`PUT api/protocols/${ID}`);
    expect(put).toHaveLength(1);
    expect(put[0]!.body).toEqual({ revision: 3, name: 'Release v2', description: 'Ship it', params: [], phases: protocol().phases });
    expect(await screen.findByText('rev 4')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('on REVISION_CONFLICT keeps the edits, shows the server revision, and sends nothing more until "Overwrite" is chosen', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: refusal(409, 'REVISION_CONFLICT', 'protocol changed', { revision: 5 }) });
    await user.type(nameInput(), ' mine');
    await save();
    const alert = await screen.findByText(/Saved by someone else/);
    expect(alert.textContent).toContain('revision 5');
    expect(alert.textContent).toContain('your edits are not saved');
    await settle();
    expect(nameInput().value).toBe('Release mine');
    expect(s.to(`PUT api/protocols/${ID}`)).toHaveLength(1);

    s.set(`PUT api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 6, name: 'Release mine' }) });
    await user.click(screen.getByRole('button', { name: 'Overwrite with my version' }));
    await settle();
    const puts = s.to(`PUT api/protocols/${ID}`);
    expect(puts).toHaveLength(2);
    expect(puts[1]!.body).toMatchObject({ revision: 5, name: 'Release mine' });
  });

  it('"Reload" asks first, then discards the edits for the server copy', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: refusal(409, 'REVISION_CONFLICT', 'protocol changed', { revision: 5 }) });
    await user.type(nameInput(), ' mine');
    await save();
    await user.click(await screen.findByRole('button', { name: 'Reload' }));
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 5, name: 'Theirs' }) });
    await user.click(await screen.findByRole('button', { name: 'Discard and reload' }));
    await settle();
    expect(nameInput().value).toBe('Theirs');
    expect(screen.queryByText(/Saved by someone else/)).toBeNull();
    expect(s.to(`PUT api/protocols/${ID}`)).toHaveLength(1);
  });

  it('places DEFINITION_INVALID messages on their card and field; others are listed under the bar', async () => {
    await open({
      [`PUT api/protocols/${ID}`]: refusal(400, 'DEFINITION_INVALID', 'invalid', { errors: [
        { path: 'phases[0].steps[1].title', code: 'FIELD_INVALID', message: 'title is required' },
        { path: 'phases[0].steps[2].command.shell', code: 'FIELD_INVALID', message: 'shell is required' },
        { path: 'phases', code: 'SUBPROTOCOL_CYCLE', message: 'reaches itself' },
      ] }),
    });
    await user.type(nameInput(), ' x');
    await save();
    await screen.findByText(/reaches itself/);
    const implement = within(phaseOf('Build')).getByRole('button', { name: /Implement/ });
    expect(implement.textContent).toContain('1 error');
    expect(implement.textContent).toContain('title is required');
    const tests = within(phaseOf('Build')).getByRole('button', { name: /Tests/ });
    expect(tests.textContent).toContain('shell is required');
    await user.click(tests);
    expect(within(screen.getByRole('form', { name: /Step:/ })).getByText('shell is required')).toBeTruthy();
  });

  it('a new protocol POSTs the draft and navigates to the created id', async () => {
    const created = protocol(undefined, { id: 'p-9999999999', revision: 1, name: 'Fresh' });
    const s = stubFetch({ 'POST api/protocols': json({ protocol: created }, 201), 'GET api/protocols': { protocols: [] } });
    render(<ProtocolEditor id="new" />);
    await user.type(await screen.findByLabelText('Name'), 'Fresh');
    await save();
    await settle();
    const post = s.to('POST api/protocols');
    expect(post).toHaveLength(1);
    expect(post[0]!.body).toEqual({ ...toBody(newDraft()), name: 'Fresh' });
    expect(location.search).toBe('?view=protocol&id=p-9999999999');
  });

  it('a new draft starts as one phase holding one freeform step', async () => {
    stubFetch({});
    render(<ProtocolEditor id="new" />);
    const phase = await screen.findByRole('region', { name: 'Phase: Phase 1' });
    expect(stepIds(phase)).toHaveLength(1);
    expect(within(phase).getByRole('button', { name: /Step 1/ }).textContent).toContain('Freeform');
  });
});

describe('parameters', () => {
  it('a param added in the Parameters section is sent in the save body, and a server error on its pattern shows at that field', async () => {
    const s = await open({
      [`PUT api/protocols/${ID}`]: (_u: URL, body: { params: unknown[] }) => (body.params.length === 1
        ? refusal(400, 'DEFINITION_INVALID', 'invalid', { errors: [{ path: 'params[0].pattern', code: 'FIELD_INVALID', message: 'is not a valid regular expression' }] })
        : { protocol: protocol() }),
    });
    await user.click(screen.getByRole('button', { name: 'Add parameter' }));
    const id = screen.getByLabelText('Parameter 1 id');
    await user.clear(id);
    await user.type(id, 'ticket');
    await user.clear(screen.getByLabelText('Parameter 1 pattern'));
    await user.type(screen.getByLabelText('Parameter 1 pattern'), '(');
    await save();
    await settle();
    expect((s.to(`PUT api/protocols/${ID}`)[0]!.body as { params: unknown[] }).params).toEqual([{ id: 'ticket', label: 'Param 1', pattern: '(' }]);
    const region = screen.getByRole('region', { name: 'Parameters' });
    const patternSlot = screen.getByLabelText('Parameter 1 pattern').parentElement!;
    expect(within(patternSlot).getByText('is not a valid regular expression')).toBeTruthy();
    expect(within(screen.getByLabelText('Parameter 1 id').parentElement!).queryByText('is not a valid regular expression')).toBeNull();
    expect(region.contains(patternSlot)).toBe(true);
    expect(screen.queryByText(/The definition is invalid/)).toBeNull();
  });

  it('a whole-param error (path params[0]) shows in the row-level slot, not under an input', async () => {
    await open({
      [`GET api/protocols/${ID}`]: { protocol: protocol(undefined, { params: [{ id: 'ticket', label: 'Ticket', pattern: '.+' }] }) },
      [`PUT api/protocols/${ID}`]: refusal(400, 'DEFINITION_INVALID', 'invalid', { errors: [{ path: 'params[0]', code: 'FIELD_INVALID', message: 'must be an object' }] }),
    });
    await user.type(nameInput(), ' v2');
    await save();
    await settle();
    const slot = document.querySelector('[data-param-row-error]')!;
    expect(slot.textContent).toBe('must be an object');
    expect(screen.getAllByText('must be an object')).toHaveLength(1);
    expect(screen.queryByText(/The definition is invalid/)).toBeNull();
  });

  it('a stored protocol’s params are loaded into the section and kept when saving', async () => {
    const declared = [{ id: 'ticket', label: 'Ticket', pattern: '[A-Z]+-[0-9]+' }];
    const s = await open({ [`GET api/protocols/${ID}`]: { protocol: protocol(undefined, { params: declared }) }, [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { params: declared, revision: 4 }) } });
    expect((screen.getByLabelText('Parameter 1 label') as HTMLInputElement).value).toBe('Ticket');
    await user.type(nameInput(), ' v2');
    await save();
    await settle();
    expect((s.to(`PUT api/protocols/${ID}`)[0]!.body as { params: unknown }).params).toEqual(declared);
  });

  it('a sub-protocol step offers one input per param of the chosen protocol and sends the mapping', async () => {
    const other = summary(undefined, { id: 'p-bbbbbbbbbb', name: 'Other', params: [{ id: 'n', label: 'Number', pattern: '[0-9]+' }] });
    const s = await open({ 'GET api/protocols': { protocols: [summary(), other] }, [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { revision: 4 }) } });
    await user.click(document.querySelector<HTMLElement>('[data-step-id="design"]')!);
    await user.selectOptions(screen.getByLabelText('Type'), 'subprotocol');
    await settle();
    await user.selectOptions(screen.getByLabelText('Sub-protocol'), 'p-bbbbbbbbbb');
    await user.type(screen.getByLabelText(/Number \(n\)/), '7');
    await save();
    await settle();
    const body = s.to(`PUT api/protocols/${ID}`)[0]!.body as { phases: { steps: { id: string; params?: unknown }[] }[] };
    expect(body.phases[0]!.steps[0]!.params).toEqual({ n: '7' });
  });
});

describe('deleting', () => {
  it('confirms, then DELETEs and returns to the list', async () => {
    const s = await open({ [`DELETE api/protocols/${ID}`]: json(null, 204) });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(s.to(`DELETE api/protocols/${ID}`)).toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: /^Delete$/, hidden: false }).then((b) => b, () => screen.getAllByRole('button', { name: 'Delete' }).at(-1)!));
    await settle();
    expect(s.to(`DELETE api/protocols/${ID}`)).toHaveLength(1);
    expect(location.search).toBe('?view=protocols');
  });

  it('shows which protocols use it when PROTOCOL_IN_USE refuses', async () => {
    await open({ [`DELETE api/protocols/${ID}`]: refusal(409, 'PROTOCOL_IN_USE', 'in use', { usedBy: ['p-aaaaaaaaaa'] }) });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);
    expect(await screen.findByText('Used by: p-aaaaaaaaaa')).toBeTruthy();
  });
});

describe('live updates', () => {
  it('reloads the open protocol on a change event when there are no edits', async () => {
    const s = await open();
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 4, name: 'Renamed elsewhere' }) });
    await emit({ type: 'protocol', id: ID });
    await settle();
    expect(nameInput().value).toBe('Renamed elsewhere');
    expect(screen.getByText('rev 4')).toBeTruthy();
  });

  it('with unsaved edits, notifies of the new revision and keeps the edits and sends no save', async () => {
    const s = await open();
    await user.type(nameInput(), ' mine');
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 4, name: 'Renamed elsewhere' }) });
    await emit({ type: 'protocol', id: ID });
    await settle();
    expect((await screen.findByText(/changed elsewhere \(now revision 4\)/)).textContent).toBeTruthy();
    expect(nameInput().value).toBe('Release mine');
    expect(screen.getByText('rev 3')).toBeTruthy();
    expect(s.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('ignores events for other protocols, and disables saving when this one is deleted', async () => {
    const s = await open();
    const gets = () => s.to(`GET api/protocols/${ID}`).length;
    await emit({ type: 'protocol', id: 'p-other' });
    await emit({ type: 'run', id: ID });
    await settle();
    expect(gets()).toBe(1);
    await user.type(nameInput(), ' x');
    await emit({ type: 'protocol', id: ID, deleted: true });
    expect(await screen.findByText('This protocol was deleted')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not adopt another copy that arrives while the user is saving (the save then conflicts, the edits stay)', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: refusal(409, 'REVISION_CONFLICT', 'protocol changed', { revision: 4 }) });
    await user.type(nameInput(), ' mine');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    s.set(`GET api/protocols/${ID}`, async () => { await gate; return { protocol: protocol(undefined, { revision: 4, name: 'Theirs' }) }; });
    await emit({ type: 'protocol', id: ID });
    await save();
    await screen.findByText(/Saved by someone else/);
    release();
    await settle();
    expect(nameInput().value).toBe('Release mine');
  });

  it('after a save whose reload fails, shows the failure and never replaces newer edits with a later copy', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { revision: 4, name: 'Release mine' }) } });
    await user.type(nameInput(), ' mine');
    s.set(`GET api/protocols/${ID}`, refusal(500, 'INTERNAL', 'boom'));
    await save();
    expect(await screen.findByText('boom (INTERNAL)')).toBeTruthy();
    await user.type(nameInput(), ' more');
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 5, name: 'Theirs' }) });
    await emit({ type: 'protocol', id: ID });
    await settle();
    expect(nameInput().value).toBe('Release mine more');
  });

  it('after a save whose reload fails, a later fetch of the SAVED revision does not replace newer edits', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { revision: 4, name: 'Release mine' }) } });
    await user.type(nameInput(), ' mine');
    s.set(`GET api/protocols/${ID}`, refusal(500, 'INTERNAL', 'boom'));
    await save();
    expect(await screen.findByText('boom (INTERNAL)')).toBeTruthy();
    expect(screen.getByText('rev 4')).toBeTruthy();
    await user.type(nameInput(), ' more');
    s.set(`GET api/protocols/${ID}`, { protocol: protocol(undefined, { revision: 4, name: 'Release mine' }) });
    await emit({ type: 'protocol', id: ID });
    await settle();
    expect(nameInput().value).toBe('Release mine more');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps text typed while a save is in flight, even though the reload returns the saved revision', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const saved = protocol(undefined, { revision: 4, name: 'Release mine' });
    const s = await open({ [`PUT api/protocols/${ID}`]: async () => { await gate; return { protocol: saved }; } });
    await user.type(nameInput(), ' mine');
    s.set(`GET api/protocols/${ID}`, { protocol: saved });
    await save();
    await user.type(nameInput(), ' typed meanwhile');
    release();
    await settle();
    expect(s.to(`PUT api/protocols/${ID}`)).toHaveLength(1);
    expect(nameInput().value).toBe('Release mine typed meanwhile');
    expect(screen.getByText('rev 4')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a confirmed discard still lands when a concurrent reload supersedes it', async () => {
    const s = await open({ [`PUT api/protocols/${ID}`]: refusal(409, 'REVISION_CONFLICT', 'protocol changed', { revision: 5 }) });
    await user.type(nameInput(), ' mine');
    await save();
    await user.click(await screen.findByRole('button', { name: 'Reload' }));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const theirs = { protocol: protocol(undefined, { revision: 5, name: 'Theirs' }) };
    let first = true;
    s.set(`GET api/protocols/${ID}`, async () => { if (first) { first = false; await gate; } return theirs; });
    await user.click(await screen.findByRole('button', { name: 'Discard and reload' }));
    await emit({ type: 'protocol', id: ID });
    await settle();
    release();
    await settle();
    expect(nameInput().value).toBe('Theirs');
    expect(screen.queryByText(/Saved by someone else/)).toBeNull();
  });

  it('disables "Overwrite with my version" once the protocol is deleted', async () => {
    await open({ [`PUT api/protocols/${ID}`]: refusal(409, 'REVISION_CONFLICT', 'protocol changed', { revision: 5 }) });
    await user.type(nameInput(), ' mine');
    await save();
    const overwrite = await screen.findByRole('button', { name: 'Overwrite with my version' });
    expect((overwrite as HTMLButtonElement).disabled).toBe(false);
    await emit({ type: 'protocol', id: ID, deleted: true });
    expect((await screen.findByRole('button', { name: 'Overwrite with my version' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('leaving with unsaved edits asks first', async () => {
    await open();
    await user.type(nameInput(), ' x');
    const { go } = await import('@/lib/route');
    act(() => go({ view: 'runs', status: 'active' }));
    expect(location.search).toBe('');
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    expect(location.search).toBe('?view=runs&status=active');
  });
});

describe('ProtocolList', () => {
  it('lists protocols with counts and revision, and reloads on a protocol event', async () => {
    const s = stubFetch({ 'GET api/protocols': { protocols: [summary()] } });
    render(<ProtocolList />);
    const row = await screen.findByRole('button', { name: /Release/ });
    expect(row.textContent).toContain('2 phases · 5 steps · rev 3');
    s.set('GET api/protocols', { protocols: [summary(undefined, { name: 'Renamed' })] });
    await emit({ type: 'protocol', id: ID });
    expect(await screen.findByRole('button', { name: /Renamed/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New protocol' }));
    expect(location.search).toBe('?view=protocol&id=new');
  });
});

// ---- decisions and branches ----
const opt = (id: string, label: string) => ({ id, label });
const st = (id: string, title: string, extra: object = {}) => ({ id, title, dod: '', type: 'freeform' as const, dependsOn: [] as string[], artifactsRequired: false, ...extra });
const choose = (options = [opt('a', 'Alpha'), opt('b', 'Beta')]) => st('choose', 'Choose', { type: 'decision', decision: { question: 'Which?', decider: 'human', options } });
const branching = (buildSteps: object[], shipSteps: object[] = [st('approve', 'Approve')]) => protocol(undefined, {
  phases: [{ id: 'build', title: 'Build', steps: buildSteps }, { id: 'ship', title: 'Ship', steps: shipSteps }] as never,
});
const putBody = (s: Awaited<ReturnType<typeof open>>) => s.to(`PUT api/protocols/${ID}`)[0]!.body as ReturnType<typeof toBody>;
const savedOk = { [`PUT api/protocols/${ID}`]: { protocol: protocol(undefined, { revision: 4 }) } };

// Invariant: a decision's options are branch columns; "Add step to <option>" adds a step conditioned on that option
// inside the branch; the step form and the phase header write `when`; an impossible column order is reported.
describe('decisions and branches', () => {
  it('turning a step into a decision shows its branch columns, and "Add step to" adds a step conditioned on that option', async () => {
    await open();
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /Design/ }));
    await user.selectOptions(screen.getByLabelText('Type'), 'decision');
    await user.type(screen.getByLabelText('Question'), 'Which way?');
    const group = within(phaseOf('Build')).getByRole('group', { name: 'Branch: Design' });
    await user.click(within(group).getByRole('button', { name: 'Add step to Option B' }));
    const added = within(group).getByRole('button', { name: /Step 4/ });
    expect(added.textContent).toContain('when Design = Option B');
    expect(added.closest('[data-branch]')!.getAttribute('data-branch')).toBe('design');
  });

  it('checking a second option in the step form puts both in the saved condition', async () => {
    const s = await open({ [`GET api/protocols/${ID}`]: { protocol: branching([choose(), st('sa', 'On alpha', { when: { step: 'choose', options: ['a'] } }), st('after', 'After')]) }, ...savedOk });
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /On alpha/ }));
    const form = screen.getByRole('form', { name: /Step:/ });
    expect((within(form).getByLabelText('Condition') as HTMLSelectElement).value).toBe('choose');
    await user.click(within(form).getByRole('checkbox', { name: /Beta/ }));
    expect(within(phaseOf('Build')).getByRole('button', { name: /On alpha/ }).textContent).toContain('when Choose = Alpha, Beta');
    await save();
    await settle();
    expect(putBody(s).phases[0]!.steps[1]!.when).toEqual({ step: 'choose', options: ['a', 'b'] });
    expect(putBody(s).phases[0]!.steps[2]).not.toHaveProperty('when');
  });

  it('a set of multi-option steps no column order can keep adjacent is reported, and the branch is shown as a list', async () => {
    await open({ [`GET api/protocols/${ID}`]: { protocol: branching([
      choose([opt('a', 'Alpha'), opt('b', 'Beta'), opt('c', 'Gamma')]),
      st('ab', 'AB', { when: { step: 'choose', options: ['a', 'b'] } }),
      st('bc', 'BC', { when: { step: 'choose', options: ['b', 'c'] } }),
      st('ca', 'CA', { when: { step: 'choose', options: ['c', 'a'] } }),
    ]) } });
    const group = within(within(phaseOf('Build')).getByRole('group', { name: 'Branch: Choose' }));
    expect(group.getByRole('status').textContent).toContain('No column order keeps every multi-option step’s options side by side: ab, bc, ca');
    // The list keeps one "Add step to" per option.
    // Each reads its option in its visible text, not only in an accessible name.
    for (const label of ['Alpha', 'Beta', 'Gamma']) expect(group.getByRole('button', { name: `Add step to ${label}` }).textContent).toBe(`Add step to ${label}`);
    await user.click(group.getByRole('button', { name: 'Add step to Gamma' }));
    expect(group.getByRole('button', { name: /Step 5/ }).textContent).toContain('when Choose = Gamma');
  });

  it('the phase "Applies" control writes the phase condition', async () => {
    const s = await open({ [`GET api/protocols/${ID}`]: { protocol: branching([choose(), st('after', 'After')]) }, ...savedOk });
    expect(within(phaseOf('Build')).queryByLabelText('Applies')).toBeNull();
    await user.selectOptions(within(phaseOf('Ship')).getByLabelText('Applies'), 'choose');
    await user.click(within(phaseOf('Ship')).getByRole('checkbox', { name: /Beta/ }));
    await user.click(within(phaseOf('Ship')).getByRole('checkbox', { name: /Alpha/ }));
    await save();
    await settle();
    expect(putBody(s).phases[1]!.when).toEqual({ step: 'choose', options: ['b'] });
  });

  it('a decision’s options are edited in the form; removing one drops it from the conditions', async () => {
    const s = await open({ [`GET api/protocols/${ID}`]: { protocol: branching([choose(), st('sb', 'On beta', { when: { step: 'choose', options: ['b'] } })]) }, ...savedOk });
    await user.click(within(phaseOf('Build')).getByRole('button', { name: /^Choose/ }));
    const form = screen.getByRole('form', { name: /Step:/ });
    await user.click(within(form).getByRole('button', { name: 'Add option' }));
    await user.click(within(form).getByRole('button', { name: 'Remove option 2' }));
    await save();
    await settle();
    expect(putBody(s).phases[0]!.steps[0]!.decision!.options.map((o) => o.id)).toEqual(['a', 'option-3']);
    expect(putBody(s).phases[0]!.steps[1]).not.toHaveProperty('when');
  });
});

// Invariant: everything inside a phase's step list that an arrow must not cross, other than a card, is marked
// data-arrow-obstacle (the router only measures cards and marked elements).
describe('arrow obstacles', () => {
  it('marks column headers, footers, the conflict warning, the "Branches of" and "on <options>" lines and move controls', async () => {
    await open({ [`GET api/protocols/${ID}`]: { protocol: branching(
      [
        choose([opt('a', 'Alpha'), opt('b', 'Beta'), opt('c', 'Gamma')]),
        st('ab', 'AB', { when: { step: 'choose', options: ['a', 'b'] } }),
        st('bc', 'BC', { when: { step: 'choose', options: ['b', 'c'] } }),
        st('ca', 'CA', { when: { step: 'choose', options: ['c', 'a'] } }),
      ],
      [st('ship-a', 'Ship A', { when: { step: 'choose', options: ['a'] } }), st('ship-b', 'Ship B', { when: { step: 'choose', options: ['b'] } })],
    ) } });
    const marked = (el: Element | null) => el?.closest('[data-arrow-obstacle]') ?? null;
    const build = phaseOf('Build');
    const ship = phaseOf('Ship');
    for (const header of [...build.querySelectorAll('[data-option-id]'), ...ship.querySelectorAll('[data-option-id]')]) expect(header.hasAttribute('data-arrow-obstacle')).toBe(true);
    for (const footer of [...within(build).getAllByRole('button', { name: /^Add step to / }), ...within(ship).getAllByRole('button', { name: /^Add step to / })]) expect(marked(footer)).not.toBeNull();
    expect(marked(within(build).getByRole('status'))).not.toBeNull();
    expect(marked(within(ship).getByText(/^Branches of/))).not.toBeNull();
    const onLines = within(build).getAllByText(/^on /);
    expect(onLines).toHaveLength(3);
    for (const line of onLines) expect(marked(line)).not.toBeNull();
    for (const move of [...build.querySelectorAll('button[aria-label^="Move step"]'), ...ship.querySelectorAll('button[aria-label^="Move step"]')]) expect(marked(move)).not.toBeNull();
    // Cards themselves are measured through data-step-id, not marked.
    expect(build.querySelector('[data-step-id="ab"]')!.hasAttribute('data-arrow-obstacle')).toBe(false);
  });
});
