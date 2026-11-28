import { describe, expect, it } from 'vitest';
import { groupErrors, parseErrors } from './validationErrors.ts';

const errors = [
  { path: 'phases[0].title', code: 'FIELD_INVALID', message: 'phase title is required' },
  { path: 'phases[0].steps[1].command.shell', code: 'FIELD_INVALID', message: 'shell is required' },
  { path: 'phases[0].steps[1].dependsOn', code: 'DEPENDENCY_CYCLE', message: 'a -> b -> a' },
  { path: 'phases[1].steps[0].items[2].id', code: 'DUPLICATE_ID', message: 'used twice' },
  { path: 'phases', code: 'SUBPROTOCOL_CYCLE', message: 'reaches itself' },
  { path: 'name', code: 'FIELD_INVALID', message: 'is required' },
];

// Invariant: every server validation error is shown somewhere: matched to its phase, step or field, else listed generally.
describe('groupErrors', () => {
  const g = groupErrors(errors);

  it('places a phase-level error on its phase, not on its steps', () => {
    expect(g.forPhase(0)).toEqual(['phase title is required']);
    expect(g.forPhase(1)).toEqual([]);
    expect(g.forStep(0, 0)).toEqual([]);
    expect(g.forStep(0, 1)).not.toContain('phase title is required');
  });

  it('places step and field errors on their step and field', () => {
    expect(g.forStep(0, 1)).toEqual(['shell is required', 'a -> b -> a']);
    expect(g.forField(0, 1, 'command')).toEqual(['shell is required']);
    expect(g.forField(0, 1, 'dependsOn')).toEqual(['a -> b -> a']);
    expect(g.forField(1, 0, 'items')).toEqual(['used twice']);
    expect(g.forStep(1, 0)).toEqual(['used twice']);
  });

  it('lists an error with no phase or step in general, with its path', () => {
    expect(g.general).toEqual(['phases: reaches itself', 'name: is required']);
  });

  it('accounts for every error: placed on a phase or step, or general', () => {
    const placed = [0, 1].flatMap((p) => g.forPhase(p)).length + [0, 1].flatMap((p) => [0, 1].flatMap((s) => g.forStep(p, s))).length;
    expect(placed + g.general.length).toBe(errors.length);
  });
});

describe('parseErrors', () => {
  it('reads details.errors and tolerates anything else', () => {
    expect(parseErrors({ errors })).toHaveLength(6);
    expect(parseErrors(undefined)).toEqual([]);
    expect(parseErrors({ errors: 'x' })).toEqual([]);
    expect(parseErrors({ errors: [null, { message: 7 }, { path: 'a', message: 'm' }] })).toEqual([{ path: 'a', code: '', message: 'm' }]);
  });
});

// Invariant: a declared param's errors are shown at that param, and never repeated in the general list.
describe('param errors', () => {
  const g = groupErrors([
    { path: 'params[0].pattern', code: 'FIELD_INVALID', message: 'not a regex' },
    { path: 'params[1]', code: 'FIELD_INVALID', message: 'must be an object' },
    { path: 'phases[0].steps[0].params.n', code: 'SUBPROTOCOL_PARAM_INVALID', message: 'bad mapping' },
  ]);

  it('places params[i].<field> on that param and field, not in general', () => {
    expect(g.forParam(0, 'pattern')).toEqual(['not a regex']);
    expect(g.forParam(0, 'label')).toEqual([]);
    expect(g.forParam(0)).toEqual(['not a regex']);
    expect(g.forParam(1)).toEqual(['must be an object']);
    expect(g.general).toEqual([]);
  });

  it('places a step’s mapping errors under the step’s params field', () => {
    expect(g.forField(0, 0, 'params')).toEqual(['bad mapping']);
  });
});
