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
/**
 * Every path stays out of every card but its own two and out of every obstacle; inside its own two cards only the
 * point where it starts or ends (within 4 px of that card's right-edge midpoint) is allowed; it starts and ends on
 * those midpoints and stays inside the gutter.
 */
function assertClear(cards: Boxes, edges: [string, string][], obstacles: Box4[] = []) {
  const paths = arrowPaths(cards, edges, { gutter: 8, maxBow: 28, obstacles });
  expect(paths).toHaveLength(edges.length);
  const inside = (c: Box4, [x, y]: [number, number]) => x > c.left + 0.5 && x < c.right - 0.5 && y > c.top + 0.5 && y < c.bottom - 0.5;
  const edgeRight = Math.max(...Object.values(cards).map((c) => c.right), ...obstacles.map((o) => o.right));
  for (const p of paths) {
    const [a, b] = [cards[p.from]!, cards[p.to]!];
    expect(p.start).toEqual({ x: a.right, y: (a.top + a.bottom) / 2 });
    expect(p.end).toEqual({ x: b.right, y: (b.top + b.bottom) / 2 });
    const pts = sample(p.d);
    for (const [id, c] of [...Object.entries(cards), ...obstacles.map((o, i) => [`obstacle ${i}`, o] as const)]) {
      const own = id === p.from || id === p.to;
      const bad = pts.filter((q) => inside(c, q) && !(own && Math.hypot(q[0] - c.right, q[1] - (c.top + c.bottom) / 2) <= 4));
      expect(bad, `${p.from}>${p.to} crosses ${id}: ${p.d}`).toEqual([]);
    }
    expect(Math.max(...pts.map(([x]) => x))).toBeLessThanOrEqual(edgeRight + 28 + 0.001);
  }
  return paths;
}
type Box4 = { top: number; bottom: number; right: number; left: number };
/** The axis-parallel segments of a routed path (a cubic has none). */
function segments(d: string) {
  const pts = [...d.matchAll(/[ML] (\S+) (\S+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  return d.includes('C') ? [] : pts.slice(1).map((q, i) => [pts[i]!, q] as const);
}
/** The longest run any two distinct edges share along the same line, in px. */
function maxShared(paths: { d: string }[]) {
  let worst = 0;
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    let shared = 0;
    for (const [p1, p2] of segments(paths[i]!.d)) for (const [q1, q2] of segments(paths[j]!.d)) {
      const horizontal = p1[1] === p2[1] && q1[1] === q2[1] && Math.abs(p1[1] - q1[1]) < 1;
      const vertical = p1[0] === p2[0] && q1[0] === q2[0] && Math.abs(p1[0] - q1[0]) < 1;
      if (!horizontal && !vertical) continue;
      const k = horizontal ? 0 : 1;
      const lo = Math.max(Math.min(p1[k], p2[k]), Math.min(q1[k], q2[k]));
      const hi = Math.min(Math.max(p1[k], p2[k]), Math.max(q1[k], q2[k]));
      shared += Math.max(0, hi - lo);
    }
    worst = Math.max(worst, shared);
  }
  return worst;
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

// Invariant: column headers, branch footers and step move controls are obstacles like cards; an arrow enters its own
// cards only at its right-edge ends; distinct routed arrows never run along the same line for more than a stub.
describe('arrowPaths around headers, controls and its own cards', () => {
  it('the reviewed layout: a decision above a branch whose second option is empty, with move controls, headers and footers', () => {
    // Top; Choose; branch [header A | header B]; Alpha in A (on its move controls' right); [footer A | footer B]; Rejoin.
    const cards = { top: box(28, 208, 0, 40), choose: box(28, 208, 48, 88), alpha: box(36, 100, 136, 176), rejoin: box(28, 208, 216, 256) };
    const obstacles = [
      box(0, 24, 0, 40), box(0, 24, 48, 88), box(8, 32, 136, 176), box(0, 24, 216, 256), // move controls
      box(8, 100, 100, 124), box(108, 200, 100, 124), // column headers
      box(8, 100, 184, 208), box(108, 200, 184, 208), // "Add step to" footers
    ];
    const paths = assertClear(cards, [['alpha', 'top'], ['choose', 'alpha'], ['alpha', 'rejoin']], obstacles);
    expect(paths.every((p) => p.d.includes(' L '))).toBe(true);
  });

  it('side-by-side siblings: alpha>beta enters Beta only at its right edge, from the gutter side', () => {
    const cards = { alpha: box(0, 100, 0, 40), beta: box(108, 208, 0, 60) };
    const [p] = assertClear(cards, [['alpha', 'beta']]);
    expect(p!.d.endsWith('L 208 30')).toBe(true);
    assertClear(cards, [['beta', 'alpha']]);
  });

  it('nested columns: no two routed arrows share a line beyond a short stub', () => {
    const cards = {
      d2: box(0, 100, 0, 40), tb: box(108, 208, 0, 40),
      sx: box(0, 46, 48, 88), sy: box(54, 100, 48, 88), tb2: box(108, 208, 48, 120),
      rejoin: box(0, 208, 128, 168),
    };
    const paths = assertClear(cards, [['sx', 'rejoin'], ['d2', 'sy'], ['sx', 'sy'], ['sy', 'tb'], ['tb', 'rejoin'], ['d2', 'rejoin'], ['sy', 'rejoin']]);
    expect(maxShared(paths)).toBeLessThanOrEqual(8);
  });

  it('six columns fanning into one step stay distinct', () => {
    const cards: Boxes = { rejoin: box(0, 698, 88, 128) };
    const obstacles: Box4[] = [];
    for (let i = 0; i < 6; i++) {
      cards[`c${i}`] = box(i * 116 + 24, i * 116 + 108, 0, 40);
      obstacles.push(box(i * 116, i * 116 + 20, 0, 40), box(i * 116, i * 116 + 108, 48, 72));
    }
    const paths = assertClear(cards, Array.from({ length: 6 }, (_, i): [string, string] => [`c${i}`, 'rejoin']), obstacles);
    expect(maxShared(paths)).toBeLessThanOrEqual(8);
  });
});
