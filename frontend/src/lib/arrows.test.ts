import { describe, expect, it } from 'vitest';
import { arrowPaths, BOW_STEP } from './arrows.ts';

const cards = {
  a: { top: 0, bottom: 40, right: 200 },
  b: { top: 60, bottom: 100, right: 200 },
  c: { top: 120, bottom: 160, right: 200 },
  d: { top: 180, bottom: 220, right: 200 },
};

// Invariant: one arrow per dependency edge, from the dependency's right-edge midpoint to the dependent's (upward edges included); overlapping spans get distinct gutter offsets.
describe('arrowPaths', () => {
  it('draws one path per edge, from the dependency to the dependent, in the edges’ order', () => {
    const paths = arrowPaths(cards, [['a', 'b'], ['b', 'c']]);
    expect(paths.map((p) => [p.from, p.to])).toEqual([['a', 'b'], ['b', 'c']]);
    expect(paths[0]!.start).toEqual({ x: 200, y: 20 });
    expect(paths[0]!.end).toEqual({ x: 200, y: 80 });
    expect(paths[1]!.start).toEqual({ x: 200, y: 80 });
    expect(paths[1]!.end).toEqual({ x: 200, y: 140 });
  });

  it('handles an upward edge (the dependent sits above its dependency)', () => {
    const [p] = arrowPaths(cards, [['c', 'a']]);
    expect(p!.start).toEqual({ x: 200, y: 140 });
    expect(p!.end).toEqual({ x: 200, y: 20 });
    expect(p!.d).toMatch(/^M 200 140 C /);
    expect(p!.d).toMatch(/200 20$/);
  });

  it('bows into the gutter on the right of both ends', () => {
    const [p] = arrowPaths(cards, [['a', 'b']], { gutter: 14 });
    expect(p!.d).toBe('M 200 20 C 214 20, 214 80, 200 80');
  });

  it('gives overlapping spans distinct bows and lets disjoint spans share one', () => {
    const bow = (d: string) => Number(/C (\S+) /.exec(d)![1]) - 200;
    const nested = arrowPaths(cards, [['a', 'c'], ['a', 'b'], ['b', 'c']], { gutter: 10 });
    const bows = nested.map((p) => bow(p.d));
    expect(new Set(bows).size).toBe(3);
    expect(Math.min(...bows)).toBe(10);
    expect(bows.every((b) => (b - 10) % BOW_STEP === 0)).toBe(true);
    const apart = arrowPaths(cards, [['a', 'b'], ['c', 'd']], { gutter: 10 });
    expect(apart.map((p) => bow(p.d))).toEqual([10, 10]);
  });

  it('skips an edge whose card was not measured', () => {
    expect(arrowPaths(cards, [['a', 'zzz']])).toEqual([]);
  });

  it('keeps every bow inside [gutter, maxBow] under heavy fan-in, still distinct per overlapping span', () => {
    const many: Record<string, { top: number; bottom: number; right: number }> = {};
    for (let i = 0; i <= 30; i++) many[`s${i}`] = { top: i * 50, bottom: i * 50 + 40, right: 200 };
    const edges = Array.from({ length: 30 }, (_, i): [string, string] => [`s${i}`, 's30']);
    const bows = arrowPaths(many, edges, { gutter: 8, maxBow: 28 }).map((p) => Number(/C (\S+) /.exec(p.d)![1]) - 200);
    expect(bows).toHaveLength(30);
    expect(Math.min(...bows)).toBeGreaterThanOrEqual(8);
    expect(Math.max(...bows)).toBeLessThanOrEqual(28);
    expect(new Set(bows.map((b) => b.toFixed(6))).size).toBe(30);
    const uncapped = arrowPaths(many, edges, { gutter: 8 }).map((p) => Number(/C (\S+) /.exec(p.d)![1]) - 200);
    expect(Math.max(...uncapped)).toBeGreaterThan(28);
  });
});
