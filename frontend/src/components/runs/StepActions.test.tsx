import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { RunDetail } from './RunView';
import { conductors, decisionRun, runView } from '@/test/fixtures';
import { render, settle, world } from '@/test/render';
import { json, refusal, stubFetch } from '@/test/stubFetch';

const ID = 'r-0123456789';
const step = (id: string, action: string) => `POST api/runs/${ID}/steps/${id}/${action}`;
let user: ReturnType<typeof world>['user'];
beforeEach(() => { ({ user } = world()); });

const open = async (stepId: string, run = runView(), extra: Record<string, unknown> = {}) => {
  const s = stubFetch({ [`GET api/runs/${ID}`]: { run }, 'GET api/conductors': { conductors }, ...extra } as never);
  render(<RunDetail id={ID} stepId={stepId} />);
  await screen.findByRole('heading', { name: 'Release 1.0' });
  return s;
};
const panel = () => within(screen.getByRole('complementary', { name: 'Step details' }));

// Invariant: the UI offers a human only the human actions: sign-off, reopen, run check (and assignment, start run elsewhere); never accept, reject or attest.
describe('sign-off', () => {
  it('requires proof, then POSTs the proof and the mapped artifacts with empty optionals omitted', async () => {
    const s = await open('approve', runView(), { [step('approve', 'signoff')]: { run: {}, step: {} } });
    const submit = panel().getByRole('button', { name: 'Sign off' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(panel().getAllByText('artifacts required').length).toBeGreaterThan(0);
    await user.click(submit);
    expect(s.to(step('approve', 'signoff'))).toHaveLength(0);

    await user.type(panel().getByLabelText('Proof'), 'Verified by hand');
    await user.click(panel().getByRole('button', { name: /File artifact/ }));
    await user.type(panel().getByLabelText('Artifact 1 path'), 'src/a.ts');
    await user.type(panel().getByLabelText('Artifact 1 lines'), '3-9');
    await user.type(panel().getByLabelText('Artifact 1 project'), 'demo');
    await user.click(panel().getByRole('button', { name: /Content artifact/ }));
    await user.type(panel().getByLabelText('Artifact 2 label'), 'note');
    await user.type(panel().getByLabelText('Artifact 2 content'), 'It works');
    await user.click(panel().getByRole('button', { name: 'Sign off' }));
    await settle();
    expect(s.to(step('approve', 'signoff'))[0]!.body).toEqual({
      proof: 'Verified by hand',
      artifacts: [{ path: 'src/a.ts', lines: '3-9', project: 'demo' }, { content: 'It works', label: 'note' }],
    });
    expect(s.to(`GET api/runs/${ID}`).length).toBeGreaterThan(1);
  });

  it('omits artifacts when none were added, and shows a refusal code and message inline as text', async () => {
    const s = await open('approve', runView(), { [step('approve', 'signoff')]: refusal(409, 'PHASE_LOCKED', 'phase ship is locked', { pending: ['build'] }) });
    await user.type(panel().getByLabelText('Proof'), 'ok');
    await user.click(panel().getByRole('button', { name: 'Sign off' }));
    expect(await panel().findByText('phase ship is locked (PHASE_LOCKED)')).toBeTruthy();
    expect(s.to(step('approve', 'signoff'))[0]!.body).toEqual({ proof: 'ok' });
    expect((panel().getByLabelText('Proof') as HTMLTextAreaElement).value).toBe('ok');
  });

  it('is not offered on a done human step', async () => {
    await open('release');
    expect(panel().queryByRole('button', { name: 'Sign off' })).toBeNull();
  });

  it.each(['implement', 'tests', 'review', 'vote', 'child'])('is not offered on the non-human step %s', async (id) => {
    await open(id);
    expect(panel().queryByRole('button', { name: 'Sign off' })).toBeNull();
    expect(panel().queryByRole('form', { name: 'Sign off' })).toBeNull();
  });
});

describe('reopen', () => {
  it('POSTs {reason} for a done step, and requires the reason', async () => {
    const s = await open('design', runView(), { [step('design', 'reopen')]: { run: {}, step: {} } });
    await user.click(panel().getByRole('button', { name: 'Reopen step' }));
    expect((panel().getByRole('button', { name: 'Confirm reopen' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(panel().getByLabelText('Reason'), 'Found a bug');
    await user.click(panel().getByRole('button', { name: 'Confirm reopen' }));
    await settle();
    expect(s.to(step('design', 'reopen'))[0]!.body).toEqual({ reason: 'Found a bug' });
  });

  it('POSTs {reason, itemId} for an accepted checklist item, and offers it only on accepted items', async () => {
    const s = await open('review', runView(), { [step('review', 'reopen')]: { run: {}, step: {} } });
    expect(panel().getAllByRole('button', { name: /Reopen item/ })).toHaveLength(1);
    await user.click(panel().getByRole('button', { name: 'Reopen item one' }));
    await user.type(panel().getByLabelText('Reason'), 'Redo it');
    await user.click(panel().getByRole('button', { name: 'Confirm reopen' }));
    await settle();
    expect(s.to(step('review', 'reopen'))[0]!.body).toEqual({ reason: 'Redo it', itemId: 'one' });
  });

  it('shows a refusal inline', async () => {
    await open('design', runView(), { [step('design', 'reopen')]: refusal(409, 'INVALID_TRANSITION', 'not done', { status: 'open' }) });
    await user.click(panel().getByRole('button', { name: 'Reopen step' }));
    await user.type(panel().getByLabelText('Reason'), 'x');
    await user.click(panel().getByRole('button', { name: 'Confirm reopen' }));
    expect(await panel().findByText('not done (INVALID_TRANSITION)')).toBeTruthy();
  });

  it('is absent for steps that are not done, and for a done sub-protocol step', async () => {
    await open('implement');
    expect(panel().queryByRole('button', { name: /Reopen/ })).toBeNull();
    document.body.innerHTML = '';
    const run = runView();
    run.phases[1]!.steps.find((s) => s.id === 'child')!.status = 'done';
    await open('child', run);
    expect(panel().queryByRole('button', { name: /Reopen/ })).toBeNull();
  });
});

describe('run check', () => {
  it('POSTs, then shows "running" until the event stream reloads the result', async () => {
    const s = await open('tests', runView(), { [step('tests', 'check')]: json({ run: {}, step: {} }, 202) });
    await user.click(panel().getByRole('button', { name: 'Run check' }));
    await settle();
    expect(s.to(step('tests', 'check'))).toHaveLength(1);
    expect(panel().getByText('running')).toBeTruthy();
    expect((panel().getByRole('button', { name: 'Run check' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows a refusal inline and allows another try', async () => {
    await open('tests', runView(), { [step('tests', 'check')]: refusal(409, 'CHECK_RUNNING', 'already running') });
    await user.click(panel().getByRole('button', { name: 'Run check' }));
    expect(await panel().findByText('already running (CHECK_RUNNING)')).toBeTruthy();
    expect((panel().getByRole('button', { name: 'Run check' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('what a human cannot do here', () => {
  it('offers no accept, reject, attest, approve or object control on any step, and only the known human actions', async () => {
    const run = runView();
    const ids = run.phases.flatMap((p) => p.steps.map((s) => s.id));
    const allowed = /^(Run check|Sign off|Reopen step|Reopen item|Open child run|File artifact|Content artifact)$/;
    for (const id of ids) {
      document.body.innerHTML = '';
      await open(id, run);
      const names = panel().queryAllByRole('button').map((b) => b.textContent!.trim());
      for (const n of names) {
        expect(n, `${id}: ${n}`).not.toMatch(/accept|reject|attest|approve|object/i);
        expect(n, `${id}: ${n}`).toMatch(allowed);
      }
    }
  });

});

describe('switching steps', () => {
  const twoChecks = () => {
    const run = runView();
    const first = run.phases[0]!.steps.find((s) => s.id === 'tests')!;
    run.phases[0]!.steps.push({ ...first, id: 'lint', title: 'Lint', check: null });
    return run;
  };

  it('does not carry one step\u2019s running check or refusal over to another step', async () => {
    const run = twoChecks();
    stubFetch({ [`GET api/runs/${ID}`]: { run }, 'GET api/conductors': { conductors }, [step('tests', 'check')]: json({ run: {}, step: {} }, 202), [step('lint', 'check')]: refusal(409, 'CHECK_RUNNING', 'lint is busy') });
    const { rerender } = render(<RunDetail id={ID} stepId="tests" />);
    await screen.findByRole('heading', { name: 'Release 1.0' });
    await user.click(panel().getByRole('button', { name: 'Run check' }));
    await settle();
    expect(panel().getByText('running')).toBeTruthy();

    rerender(<RunDetail id={ID} stepId="lint" />);
    expect(panel().queryByText('running')).toBeNull();
    expect((panel().getByRole('button', { name: 'Run check' }) as HTMLButtonElement).disabled).toBe(false);
    await user.click(panel().getByRole('button', { name: 'Run check' }));
    expect(await panel().findByText('lint is busy (CHECK_RUNNING)')).toBeTruthy();

    rerender(<RunDetail id={ID} stepId="tests" />);
    expect(panel().queryByText('lint is busy (CHECK_RUNNING)')).toBeNull();
  });
});

// Invariant: a human records a human-decided decision with a choice and a reason; a done decision offers no reopen;
// a skipped or pending step offers no action at all.
describe('decisions', () => {
  it('the human decision form needs a choice and a reason, then POSTs {proof, option}', async () => {
    const s = await open('choose', decisionRun(null), { [step('choose', 'signoff')]: { run: {}, step: {} } });
    const submit = panel().getByRole('button', { name: 'Record decision' }) as HTMLButtonElement;
    await user.type(panel().getByLabelText('Why'), 'Beta is safer');
    expect(submit.disabled).toBe(true);
    await user.click(panel().getByRole('radio', { name: /Beta/ }));
    await user.click(submit);
    await settle();
    expect(s.to(step('choose', 'signoff'))[0]!.body).toEqual({ proof: 'Beta is safer', option: 'b' });
  });

  it('a worker-decided decision has no form in the page', async () => {
    await open('choose', decisionRun(null, undefined, 'worker'));
    expect(panel().getByText(/decided by a worker/)).toBeTruthy();
    expect(panel().queryByRole('button', { name: 'Record decision' })).toBeNull();
  });

  it('a done decision shows its choice, says it is final and offers no reopen', async () => {
    await open('choose', decisionRun('a'));
    expect(panel().getByText('Decisions are final.')).toBeTruthy();
    expect(panel().getByText('chosen').closest('li')!.getAttribute('data-option-id')).toBe('a');
    expect(panel().getByText(/Choice:/).textContent).toContain('Alpha');
    expect(panel().queryByRole('button', { name: /Reopen/ })).toBeNull();
    expect(panel().queryByRole('button', { name: 'Record decision' })).toBeNull();
  });

  it('a skipped human step and a pending command step offer no sign-off, check or reopen', async () => {
    const skipped = decisionRun('a');
    skipped.phases[0]!.steps[2]!.type = 'human';
    await open('beta-step', skipped);
    expect(panel().getByRole('status').textContent).toContain('not applicable: Choose chose Alpha');
    expect(panel().queryAllByRole('button')).toHaveLength(0);
  });

  it('a pending command step offers no run check', async () => {
    const pending = decisionRun(null);
    pending.phases[0]!.steps[1]!.type = 'command';
    await open('alpha-step', pending);
    expect(panel().getByRole('status').textContent).toContain('waiting on decision: Choose');
    expect(panel().queryByRole('button', { name: 'Run check' })).toBeNull();
  });
});
