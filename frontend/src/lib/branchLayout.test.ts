import { describe, expect, it } from 'vitest';
import { columnOrder, layoutPhase, type Block, type LayoutPhase, type LayoutStep } from './branchLayout.ts';

const s = (id: string, when?: [string, ...string[]]): LayoutStep => ({ id, type: 'freeform', ...(when ? { when: { step: when[0], options: when.slice(1) } } : {}) });
const d = (id: string, options: string[], when?: [string, ...string[]]): LayoutStep => ({ ...s(id, when), type: 'decision', decision: { options: options.map((o) => ({ id: o, label: o.toUpperCase() })) } });
const ph = (...steps: LayoutStep[]): LayoutPhase => ({ steps });
const step = (stepId: string): Block => ({ kind: 'step', stepId });
const branchOf = (b: Block | undefined) => {
  if (b?.kind !== 'branch') throw new Error(`not a branch: ${JSON.stringify(b)}`);
  return b;
};
// Each row as `id@col+span`.
const grid = (b: Block | undefined) => branchOf(b).rows.map((r) => r.map((c) => `${c.block.kind === 'step' ? c.block.stepId : `[${c.block.decisionId}]`}@${c.col}+${c.span}`));

// Invariant: one pure model places every step of a phase: full width, in the columns of the options its condition
// names (adjacent when any order allows), nested under nested decisions, or as a list when no order fits.
describe('columnOrder', () => {
  it('keeps the definition order when every span already fits', () => {
    expect(columnOrder(['a', 'b', 'c'], [['a', 'b'], ['b', 'c']])).toEqual(['a', 'b', 'c']);
  });
  it('reorders to put a span’s options side by side', () => {
    expect(columnOrder(['a', 'b', 'c'], [['a', 'c']])).toEqual(['a', 'c', 'b']);
  });
  it('is null when no order keeps every span adjacent', () => {
    expect(columnOrder(['a', 'b', 'c'], [['a', 'b'], ['b', 'c'], ['a', 'c']])).toBeNull();
  });
});

describe('layoutPhase', () => {
  it('a phase without conditions is a list of full-width steps, one unit wide', () => {
    expect(layoutPhase([ph(s('x'), s('y'))], 0)).toEqual({ blocks: [step('x'), step('y')], units: 1 });
  });

  it('a decision is followed by its branch block: one column per option, its steps side by side', () => {
    const l = layoutPhase([ph(d('dd', ['a', 'b']), s('sa', ['dd', 'a']), s('sb', ['dd', 'b']), s('after'))], 0);
    expect(l.blocks.map((b) => (b.kind === 'step' ? b.stepId : `[${b.decisionId}]`))).toEqual(['dd', '[dd]', 'after']);
    const b = branchOf(l.blocks[1]);
    expect([b.columns, b.conflict, b.foreign, b.units]).toEqual([['a', 'b'], null, false, 2]);
    expect(grid(b)).toEqual([['sa@0+1', 'sb@1+1']]);
    expect(l.units).toBe(2);
  });

  it('a decision with no steps on its branches still gets its (empty) columns', () => {
    const b = branchOf(layoutPhase([ph(d('dd', ['a', 'b', 'c']))], 0).blocks[1]);
    expect([b.columns, b.rows, b.units]).toEqual([['a', 'b', 'c'], [], 3]);
  });

  it('a step on several options spans their columns, reordered to be adjacent', () => {
    const b = branchOf(layoutPhase([ph(d('dd', ['a', 'b', 'c']), s('ac', ['dd', 'a', 'c']), s('sb', ['dd', 'b']))], 0).blocks[1]);
    expect(b.columns).toEqual(['a', 'c', 'b']);
    expect(grid(b)).toEqual([['ac@0+2', 'sb@2+1']]);
  });

  it('rows stack per column in definition order (skyline): a spanning step goes below the taller column', () => {
    const b = branchOf(layoutPhase([ph(d('dd', ['a', 'b']), s('a1', ['dd', 'a']), s('a2', ['dd', 'a']), s('b1', ['dd', 'b']), s('ab', ['dd', 'a', 'b']), s('b2', ['dd', 'b']))], 0).blocks[1]);
    expect(grid(b)).toEqual([['a1@0+1', 'b1@1+1'], ['a2@0+1'], ['ab@0+2'], ['b2@1+1']]);
  });

  it('a nested decision’s block sits right under it, in the same columns, and widens the outer branch', () => {
    const l = layoutPhase([ph(d('d1', ['a', 'b']), d('d2', ['x', 'y'], ['d1', 'a']), s('sx', ['d2', 'x']), s('tb', ['d1', 'b']))], 0);
    const outer = branchOf(l.blocks[1]);
    expect(grid(outer)).toEqual([['d2@0+1', 'tb@1+1'], ['[d2]@0+1']]);
    const inner = branchOf(outer.rows[1]![0]!.block);
    expect([inner.columns, grid(inner), inner.units]).toEqual([['x', 'y'], [['sx@0+1']], 2]);
    expect([outer.units, l.units]).toEqual([4, 4]);
  });

  it('steps conditioned on an earlier phase’s decision form a foreign block, nested under its own decision’s block when that is here', () => {
    const phases = [ph(d('d1', ['a', 'b']), d('d2', ['x', 'y'], ['d1', 'a'])), ph(s('sb', ['d1', 'b']), s('tx', ['d2', 'x']), s('plain'))];
    const l = layoutPhase(phases, 1);
    expect(l.blocks.map((b) => (b.kind === 'step' ? b.stepId : `[${b.decisionId}]`))).toEqual(['[d1]', 'plain']);
    const outer = branchOf(l.blocks[0]);
    expect(outer.foreign).toBe(true);
    expect(grid(outer)).toEqual([['sb@1+1', '[d2]@0+1']]);
    const inner = branchOf(outer.rows[0]![1]!.block);
    expect([inner.foreign, grid(inner)]).toEqual([true, [['tx@0+1']]]);
  });

  it('a foreign block without its parent block here sits at the top level', () => {
    const l = layoutPhase([ph(d('d1', ['a', 'b']), d('d2', ['x', 'y'], ['d1', 'a'])), ph(s('tx', ['d2', 'x']))], 1);
    expect(branchOf(l.blocks[0]).decisionId).toBe('d2');
  });

  it('a forward, unknown, non-decision or optionless condition renders the step full width', () => {
    const l = layoutPhase([ph(s('early', ['dd', 'a']), d('dd', ['a', 'b']), s('ghost', ['nope', 'a']), s('plain'), s('np', ['plain', 'a']), s('none', ['dd', 'zz']))], 0);
    expect(l.blocks.filter((b) => b.kind === 'step').map((b) => (b as { stepId: string }).stepId)).toEqual(['early', 'dd', 'ghost', 'plain', 'np', 'none']);
    expect(branchOf(l.blocks[2]).rows).toEqual([]);
  });

  it('when no column order fits, the branch is a list of full-width rows naming the conflicting steps', () => {
    const b = branchOf(layoutPhase([ph(d('dd', ['a', 'b', 'c']), s('ab', ['dd', 'a', 'b']), s('bc', ['dd', 'b', 'c']), s('ca', ['dd', 'c', 'a']), s('sa', ['dd', 'a']))], 0).blocks[1]);
    expect([b.columns, b.conflict, b.units]).toEqual([['a', 'b', 'c'], ['ab', 'bc', 'ca'], 1]);
    expect(grid(b)).toEqual([['ab@0+3'], ['bc@0+3'], ['ca@0+3'], ['sa@0+3']]);
  });
});
