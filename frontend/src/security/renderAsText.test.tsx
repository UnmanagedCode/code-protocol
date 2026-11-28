import { cleanup, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from '@/App';
import { ProtocolEditor } from '@/components/editor/ProtocolEditor';
import { RunDetail } from '@/components/runs/RunView';
import { StartRunDialog } from '@/components/runs/StartRunDialog';
import { resetRoute } from '@/lib/route';
import { brief, decisionRun, protocol, runView, summary } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { refusal, stubFetch } from '@/test/stubFetch';

// Invariant: user content never becomes markup. Every user-authored string is set to a payload and rendered
// across the editor, both lists and every run panel, plus refusals and conductor labels: no img, script or
// link appears, nothing runs, and each payload is on the page as literal text.
const PAYLOADS = [
  '<img src=x onerror=window.__pwned=1>',
  '<script>window.__pwned=1</script>',
  'javascript:window.__pwned=1',
];
const RUN = 'r-0123456789';
let user: ReturnType<typeof world>['user'];
beforeEach(() => {
  ({ user } = world());
  delete (window as unknown as { __pwned?: number }).__pwned;
});

/** The page text, with the value of every field, where a payload may legitimately sit. */
const pageText = (root: HTMLElement) =>
  root.textContent + [...root.querySelectorAll('input, textarea, option')].map((e) => (e as HTMLInputElement).value + (e.textContent ?? '')).join('\n');

function assertNoMarkup(root: HTMLElement) {
  expect(root.querySelectorAll('img, script, a[href], iframe, object, embed, link, style')).toHaveLength(0);
  expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
}

describe.each(PAYLOADS)('payload %s', (payload) => {
  const t = () => payload;

  it('is text in the protocol list and the editor, including the step form of every type', async () => {
    stubFetch({
      'GET api/protocols': { protocols: [summary(t), summary(t, { id: 'p-bbbbbbbbbb' })] },
      'GET api/protocols/p-0123456789': { protocol: protocol(t) },
    });
    history.replaceState(null, '', '?view=protocols');
    resetRoute();
    const list = render(<App />);
    await screen.findAllByText(payload, { exact: false });
    assertNoMarkup(list.container);
    expect(pageText(list.container)).toContain(payload);
    cleanup();

    const { container } = render(<ProtocolEditor id="p-0123456789" />);
    await screen.findByRole('group', { name: 'Phases' });
    expect(pageText(container)).toContain(payload);
    for (const type of ['freeform', 'checklist', 'command', 'human']) {
      const card = container.querySelector<HTMLElement>(`[data-step-id="${type === 'freeform' ? 'design' : type === 'checklist' ? 'checklist' : type === 'command' ? 'tests' : 'approve'}"]`)!;
      await user.click(card);
      const form = screen.getByRole('form', { name: /Step:/ });
      expect(pageText(form)).toContain(payload);
      assertNoMarkup(container);
    }
    // The quorum and sub-protocol forms: a step switched to each type (the sub-protocol choices are fetched protocol names).
    await user.click(container.querySelector<HTMLElement>('[data-step-id="design"]')!);
    for (const type of ['quorum', 'subprotocol']) {
      await user.selectOptions(screen.getByLabelText('Type'), type);
      await settle();
      const form = screen.getByRole('form', { name: /Step:/ });
      expect(within(form).getByLabelText(type === 'quorum' ? 'Approvals required' : 'Sub-protocol')).toBeTruthy();
      expect(pageText(form)).toContain(payload);
      assertNoMarkup(container);
    }
    const options = [...screen.getByLabelText('Sub-protocol').querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toContain(payload);
  });

  it('is text in the Parameters section, the start-run param inputs and the run header', async () => {
    const declared = [{ id: 'ticket', label: payload, pattern: payload }];
    stubFetch({
      'GET api/protocols': { protocols: [summary(t, { params: declared })] },
      'GET api/protocols/p-0123456789': { protocol: protocol(t, { params: declared }) },
      'GET api/conductors': { conductors: [] },
      [`GET api/runs/${RUN}`]: { run: { ...runView(t), params: [{ id: 'ticket', label: payload, value: payload }] } },
    });
    const editor = render(<ProtocolEditor id="p-0123456789" />);
    await screen.findByRole('group', { name: 'Phases' });
    const region = screen.getByRole('region', { name: 'Parameters' });
    expect(pageText(region)).toContain(payload);
    assertNoMarkup(editor.container);
    cleanup();

    const dialog = render(<StartRunDialog open onClose={() => {}} />);
    await screen.findByRole('option', { name: payload });
    await user.selectOptions(screen.getByLabelText('Protocol'), 'p-0123456789');
    expect(pageText(dialog.baseElement)).toContain(payload);
    assertNoMarkup(dialog.baseElement);
    cleanup();

    const run = render(<RunDetail id={RUN} />);
    await screen.findAllByRole('heading', { name: payload });
    expect(pageText(run.container)).toContain(payload);
    assertNoMarkup(run.container);
  });

  it('is text in the run list and the start-run dialog, conductor labels included', async () => {
    stubFetch({
      'GET api/runs': { runs: [brief(t)] },
      'GET api/protocols': { protocols: [summary(t)] },
      'GET api/conductors': { conductors: [{ sessionId: 'c0nd0001', displayLabel: payload, status: payload }] },
    });
    history.replaceState(null, '', '?view=runs&status=active');
    resetRoute();
    const { container } = render(<App />);
    await screen.findByRole('button', { name: 'Start run' });
    await screen.findAllByText(payload, { exact: false, selector: 'button *' });
    expect(pageText(container)).toContain(payload);
    await user.click(screen.getByRole('button', { name: 'Start run' }));
    await settle();
    expect(pageText(within(await screen.findByRole('dialog')).getByLabelText('Conductor').parentElement!)).toContain(payload);
    assertNoMarkup(container);
  });

  it('is text in decisions: branch headers, cards, the decision form, the run branches and the decision panel', async () => {
    const step = (id: string, extra: object) => ({ id, title: t(), dod: '', type: 'freeform', dependsOn: [], artifactsRequired: false, ...extra });
    stubFetch({
      'GET api/protocols': { protocols: [] },
      'GET api/protocols/p-0123456789': { protocol: protocol(t, { phases: [
        { id: 'build', title: t(), steps: [
          step('choose', { type: 'decision', decision: { question: t(), decider: 'human', options: [{ id: 'a', label: t() }, { id: payload, label: t() }] } }),
          step('sa', { when: { step: 'choose', options: [payload] } }),
        ] },
        { id: 'ship', title: t(), when: { step: 'choose', options: ['a', payload] }, steps: [step('late', {})] },
      ] as never }) },
    });
    const editor = render(<ProtocolEditor id="p-0123456789" />);
    await screen.findByRole('group', { name: `Branch: ${payload}` });
    expect(pageText(editor.container)).toContain(payload);
    await user.click(editor.container.querySelector<HTMLElement>('[data-step-id="choose"]')!);
    expect(pageText(screen.getByRole('form', { name: /Step:/ }))).toContain(payload);
    await user.click(editor.container.querySelector<HTMLElement>('[data-step-id="sa"]')!);
    expect(pageText(screen.getByRole('form', { name: /Step:/ }))).toContain(payload);
    assertNoMarkup(editor.container);

    for (const [chosen, stepId] of [[null, 'choose'], ['a', 'beta-step'], ['a', 'choose']] as const) {
      cleanup();
      stubFetch({ [`GET api/runs/${RUN}`]: { run: decisionRun(chosen, t) }, 'GET api/conductors': { conductors: [] } });
      const { container } = render(<RunDetail id={RUN} stepId={stepId} />);
      await screen.findAllByRole('heading', { name: payload });
      await settle();
      expect(within(screen.getByRole('group', { name: `Branch: ${payload}` })).getAllByText(payload, { exact: false }).length).toBeGreaterThan(0);
      expect(pageText(screen.getByRole('complementary', { name: 'Step details' })), stepId).toContain(payload);
      assertNoMarkup(container);
    }
  });

  it('is text in every panel of a run, in its trail, and in refusals and conductor labels', async () => {
    const run = runView(t);
    const stepIds = run.phases.flatMap((p) => p.steps.map((s) => s.id));
    for (const id of stepIds) {
      cleanup();
      stubFetch({
        [`GET api/runs/${RUN}`]: { run },
        'GET api/conductors': { conductors: [{ sessionId: 'c0nd0001', displayLabel: payload, status: 'idle' }] },
        [`POST api/runs/${RUN}/steps/approve/signoff`]: refusal(409, 'PHASE_LOCKED', payload, { text: payload }),
      });
      const { container } = render(<RunDetail id={RUN} stepId={id} />);
      await screen.findAllByRole('heading', { name: payload });
      await settle();
      const panel = screen.getByRole('complementary', { name: 'Step details' });
      expect(pageText(container), id).toContain(payload);
      expect(panel.textContent!.length, id).toBeGreaterThan(0);
      assertNoMarkup(container);
      if (id === 'approve') {
        await user.type(within(panel).getByLabelText('Proof'), payload);
        await user.click(within(panel).getByRole('button', { name: 'Sign off' }));
        await within(panel).findByText(new RegExp(`${payload.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(PHASE_LOCKED\\)`));
        expect(pageText(panel)).toContain(payload);
        assertNoMarkup(container);
      }
    }
  });
});
