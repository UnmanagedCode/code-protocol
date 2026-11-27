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

// ---- branch columns: arrows route around cards in other columns ----
type Boxes = Record<string, { top: number; bottom: number; right: number; left: number }>;
/** Points every ~1px along an `M … L … C …` path. */
function sample(d: string): [number, number][] {
  const nums = (s: string) => s.trim().split(/[\s,]+/).map(Number);
  const out: [number, number][] = [];
  let at: [number, number] = [0, 0];
  for (const [, cmd, args] of d.matchAll(/([MLC])([^MLC]*)/g)) {
    const n = nums(args!);
    if (cmd === 'M') { at = [n[0]!, n[1]!]; out.push(at); continue; }
    const to: [number, number] = cmd === 'L' ? [n[0]!, n[1]!] : [n[4]!, n[5]!];
    const steps = Math.max(2, Math.ceil(Math.hypot(to[0] - at[0], to[1] - at[1])) * (cmd === 'C' ? 3 : 1));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (cmd === 'L') out.push([at[0] + (to[0] - at[0]) * t, at[1] + (to[1] - at[1]) * t]);
      else {
        const u = 1 - t;
        const bez = (k: 0 | 1) => u * u * u * at[k] + 3 * u * u * t * n[k]! + 3 * u * t * t * n[2 + k]! + t * t * t * to[k];
        out.push([bez(0), bez(1)]);
      }
    }
    at = to;
  }
  return out;
}
/** Every path stays out of every card but its own two, and starts and ends on their right-edge midpoints. */
function assertClear(cards: Boxes, edges: [string, string][]) {
  const paths = arrowPaths(cards, edges, { gutter: 8, maxBow: 28 });
  expect(paths).toHaveLength(edges.length);
  for (const p of paths) {
    const [a, b] = [cards[p.from]!, cards[p.to]!];
    expect(p.start).toEqual({ x: a.right, y: (a.top + a.bottom) / 2 });
    expect(p.end).toEqual({ x: b.right, y: (b.top + b.bottom) / 2 });
    for (const [id, c] of Object.entries(cards)) {
      if (id === p.from || id === p.to) continue;
      const inside = sample(p.d).filter(([x, y]) => x > c.left + 0.5 && x < c.right - 0.5 && y > c.top + 0.5 && y < c.bottom - 0.5);
      expect(inside, `${p.from}>${p.to} crosses ${id}: ${p.d}`).toEqual([]);
    }
    expect(Math.max(...sample(p.d).map(([x]) => x))).toBeLessThanOrEqual(208 + 28 + 0.001);
  }
  return paths;
}
// Columns A (0–100) and B (108–208) with 8 px gaps; full-width cards span 0–208.
const box = (left: number, right: number, top: number, bottom: number) => ({ left, right, top, bottom });

// Invariant: in branch layouts no arrow crosses a card other than its two ends, and every arrow still starts and ends
// at its cards' right-edge midpoints inside the gutter.
describe('arrowPaths around branch columns', () => {
  it('a dependency from a left column to a full-width step goes around the card beside it', () => {
    const cards = { alpha: box(0, 100, 0, 40), beta: box(108, 208, 0, 40), rejoin: box(0, 208, 48, 88) };
    const [p] = assertClear(cards, [['alpha', 'rejoin']]);
    expect(p!.d).toMatch(/ L /);
  });

  it('a step spanning both columns, a same-row cross-column edge, and an upward edge stay clear', () => {
    const cards = { alpha: box(0, 100, 0, 40), beta: box(108, 208, 0, 40), both: box(0, 208, 48, 88), rejoin: box(0, 208, 96, 136) };
    assertClear(cards, [['alpha', 'both'], ['alpha', 'beta'], ['alpha', 'rejoin'], ['beta', 'rejoin'], ['rejoin', 'alpha']]);
  });

  it('nested branch columns inside a column stay clear of the inner and outer neighbours', () => {
    const cards = {
      d2: box(0, 100, 0, 40), tb: box(108, 208, 0, 40),
      sx: box(0, 46, 48, 88), sy: box(54, 100, 48, 88), tb2: box(108, 208, 48, 120),
      rejoin: box(0, 208, 128, 168),
    };
    assertClear(cards, [['sx', 'rejoin'], ['d2', 'sy'], ['sx', 'sy'], ['sy', 'tb'], ['tb', 'rejoin']]);
  });

  it('keeps the plain curve when no other card is in the way', () => {
    const cards = { alpha: box(0, 100, 0, 40), beta: box(108, 208, 0, 40), b2: box(108, 208, 48, 88) };
    const [p] = assertClear(cards, [['beta', 'b2']]);
    expect(p!.d).toMatch(/^M 208 20 C /);
  });
});
