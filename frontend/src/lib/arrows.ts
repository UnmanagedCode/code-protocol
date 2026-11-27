// Dependency-arrow geometry, pure so it is unit-tested without a layout engine
// (happy-dom has none; the Playwright harness checks the real rendering).

/** A box in the container's pixels. `left` defaults to -Infinity (a box reaching the container's left edge). */
export interface CardBox { top: number; bottom: number; right: number; left?: number }
export interface Point { x: number; y: number }
export interface ArrowPath { from: string; to: string; d: string; start: Point; end: Point }

/** Extra bow per overlapping span, in px, when the gutter has room. */
export const BOW_STEP = 6;
/** Offsets, in px, of a routed segment from the edge of the box it runs beside: the lanes of an 8 px gap. */
const LANES = [4, 2, 6];
/** The length, in px, a route may grow to avoid running along another arrow. */
const SHARE_PENALTY = 240;

interface Box { l: number; r: number; t: number; b: number }
interface Seg { at: number; lo: number; hi: number }
interface Route { cost: number; gutter: boolean; lo: number; hi: number; d: (gutterX: number) => string; h: Seg[]; v: Seg[] }
const boxOf = (c: CardBox): Box => ({ l: c.left ?? -Infinity, r: c.right, t: c.top, b: c.bottom });
// Whether a box's interior meets the axis-aligned segment, or the box, [x1,x2]×[y1,y2].
const hits = (c: Box, x1: number, x2: number, y1: number, y2: number) =>
  Math.min(x1, x2) < c.r && Math.max(x1, x2) > c.l && Math.min(y1, y2) < c.b && Math.max(y1, y2) > c.t;
const seg = (at: number, a: number, b: number): Seg => ({ at, lo: Math.min(a, b), hi: Math.max(a, b) });
// Whether a parallel segment already placed by another arrow runs along this one.
const runsAlong = (placed: Seg[], s: Seg) => placed.some((p) => Math.abs(p.at - s.at) < 1.5 && Math.min(p.hi, s.hi) - Math.max(p.lo, s.lo) > 1);

/**
 * One path per edge `[dependency, dependent]`, from the dependency card's right-edge midpoint to the dependent's.
 *
 * - Two cards with the same right edge and nothing else in between (a plain column) get a cubic bowing right into the
 *   gutter; it never enters either card.
 * - Otherwise the path is routed orthogonally around every card and every `obstacles` box (column headers, editor
 *   controls), its own two cards included, so it leaves and enters each card only at its right edge. The candidate
 *   routes are a vertical beside both cards, a Z through a clear horizontal channel, and a detour through the gutter
 *   right of everything; each runs in a lane (`LANES`) of the gap it uses. The shortest clear one wins, and running
 *   along a segment another arrow already took costs `SHARE_PENALTY`, so distinct edges stay apart.
 *
 * Edges that use the gutter, and whose spans there overlap, get increasing bow. `gutter` is the first bow; with
 * `maxBow` the bows are compressed into [gutter, maxBow], so a heavy fan-in stays inside the column's gutter. An edge
 * naming an unmeasured card is skipped.
 */
export function arrowPaths(
  cards: Record<string, CardBox>,
  edges: readonly (readonly [string, string])[],
  { gutter = 12, maxBow, obstacles = [] }: { gutter?: number; maxBow?: number; obstacles?: readonly CardBox[] } = {},
): ArrowPath[] {
  const all = Object.entries(cards).map(([id, c]) => ({ id, box: boxOf(c) }));
  const extra = obstacles.map(boxOf);
  const edgeRight = Math.max(...all.map((c) => c.box.r), ...extra.map((o) => o.r));
  const placedH: Seg[] = [];
  const placedV: Seg[] = [];
  const routed = edges
    .filter(([from, to]) => cards[from] && cards[to])
    .map(([from, to]) => {
      const a = boxOf(cards[from]!);
      const b = boxOf(cards[to]!);
      const start = { x: a.r, y: (a.t + a.b) / 2 };
      const end = { x: b.r, y: (b.t + b.b) / 2 };
      const others = [...all.filter((c) => c.id !== from && c.id !== to).map((c) => c.box), ...extra];
      // The cubic stays inside the hull of its control points, which starts at the shared right edge.
      const curveFree = Math.abs(a.r - b.r) < 0.5 && !others.some((o) => hits(o, a.r, edgeRight + (maxBow ?? gutter), start.y, end.y));
      const curve: Route = {
        cost: 0, gutter: true, lo: Math.min(start.y, end.y), hi: Math.max(start.y, end.y), h: [], v: [],
        d: (x) => { const bow = x - edgeRight; return `M ${start.x} ${start.y} C ${start.x + bow} ${start.y}, ${end.x + bow} ${end.y}, ${end.x} ${end.y}`; },
      };
      const route = (curveFree ? curve : routeAround(a, b, start, end, [...others, a, b], { edgeRight, gutter, placedH, placedV })) ?? curve;
      placedH.push(...route.h);
      placedV.push(...route.v);
      return { from, to, start, end, route };
    });

  const inGutter = routed.filter((e) => e.route.gutter).sort((p, q) => p.route.lo - q.route.lo || p.route.hi - q.route.hi);
  const placed: { lo: number; hi: number; level: number }[] = [];
  const levels = new Map(inGutter.map((e) => {
    const taken = new Set(placed.filter((p) => p.lo <= e.route.hi && e.route.lo <= p.hi).map((p) => p.level));
    let level = 0;
    while (taken.has(level)) level++;
    placed.push({ lo: e.route.lo, hi: e.route.hi, level });
    return [e, level] as const;
  }));
  const top = Math.max(0, ...levels.values());
  const step = maxBow !== undefined && top > 0 ? Math.min(BOW_STEP, Math.max(0, maxBow - gutter) / top) : BOW_STEP;
  // Back in the caller's edge order.
  return routed.map((e) => ({ from: e.from, to: e.to, d: e.route.d(edgeRight + gutter + (levels.get(e) ?? 0) * step), start: e.start, end: e.end }));
}

/**
 * The cheapest clear orthogonal route of one edge, or null when none is clear (the caller then keeps the cubic).
 * `obs` holds every box the route must stay out of, both cards included.
 */
function routeAround(a: Box, b: Box, start: Point, end: Point, obs: Box[], ctx: { edgeRight: number; gutter: number; placedH: Seg[]; placedV: Seg[] }): Route | null {
  const { edgeRight, gutter, placedH, placedV } = ctx;
  const clearH = (y: number, x1: number, x2: number) => !obs.some((o) => hits(o, x1, x2, y, y));
  const clearV = (x: number, y1: number, y2: number) => !obs.some((o) => hits(o, x, x, y1, y2));
  // The lanes in the gap right of a card at height y0 (bounded by the next box to its right, or the gutter).
  const lanes = (c: Box, y0: number) => {
    const next = Math.min(edgeRight + gutter, ...obs.filter((o) => o.l >= c.r && y0 > o.t && y0 < o.b).map((o) => o.l));
    const xs = LANES.map((k) => c.r + k).filter((x) => x < next - 1);
    return xs.length > 0 ? xs : [(c.r + next) / 2];
  };
  const channels = [...new Set(obs.flatMap((o) => LANES.flatMap((k) => [o.t - k, o.b + k])))];
  const routes: Route[] = [];
  const add = (len: number, h: Seg[], v: Seg[], d: (x: number) => string) => {
    const shared = h.some((x) => runsAlong(placedH, x)) || v.some((x) => runsAlong(placedV, x));
    routes.push({ cost: len + (shared ? SHARE_PENALTY : 0), gutter: false, lo: 0, hi: 0, h, v, d });
  };
  const M = `M ${start.x} ${start.y}`;
  const END = `L ${end.x} ${end.y}`;
  // 1. A vertical in a lane right of the farther-right card, joined by straight stubs.
  for (const x of a.r >= b.r ? lanes(a, start.y) : lanes(b, end.y)) {
    if (x <= Math.max(a.r, b.r) || !clearH(start.y, a.r, x) || !clearH(end.y, b.r, x) || !clearV(x, start.y, end.y)) continue;
    add((x - a.r) + (x - b.r) + Math.abs(end.y - start.y), [], [seg(x, start.y, end.y)], () => `${M} L ${x} ${start.y} L ${x} ${end.y} ${END}`);
  }
  const xsAll = lanes(a, start.y);
  const xtAll = lanes(b, end.y);
  const X = edgeRight + gutter;
  const shares = (h: Seg[], v: Seg[]) => h.some((x) => runsAlong(placedH, x)) || v.some((x) => runsAlong(placedV, x));
  // A leg of a gutter route: from a card's right edge, down a lane to a channel, along it to the gutter.
  interface Leg { y: number; x: number; cost: number; h: Seg; v: Seg }
  const outLegs: Leg[] = [];
  const backLegs: Leg[] = [];
  for (const y of channels) {
    for (const xs of xsAll) {
      if (!clearV(xs, start.y, y)) continue;
      const out = (xs - a.r) + Math.abs(y - start.y);
      // 2. A Z: drop beside the dependency, across a channel, drop beside the dependent.
      for (const xt of xtAll) {
        if (!clearH(y, xs, xt) || !clearV(xt, y, end.y)) continue;
        add(out + Math.abs(xt - xs) + Math.abs(end.y - y) + (xt - b.r), [seg(y, xs, xt)], [seg(xs, start.y, y), seg(xt, y, end.y)],
          () => `${M} L ${xs} ${start.y} L ${xs} ${y} L ${xt} ${y} L ${xt} ${end.y} ${END}`);
      }
      if (clearH(y, xs, edgeRight + 1)) {
        const h = seg(y, xs, edgeRight);
        const v = seg(xs, start.y, y);
        outLegs.push({ y, x: xs, h, v, cost: out + (X - xs) + (shares([h], [v]) ? SHARE_PENALTY : 0) });
      }
    }
    for (const xt of xtAll) {
      if (!clearH(y, xt, edgeRight + 1) || !clearV(xt, y, end.y)) continue;
      const h = seg(y, xt, edgeRight);
      const v = seg(xt, y, end.y);
      backLegs.push({ y, x: xt, h, v, cost: (X - xt) + Math.abs(end.y - y) + (xt - b.r) + (shares([h], [v]) ? SHARE_PENALTY : 0) });
    }
  }
  // 3. Out to the gutter along one channel, back along another: the cheapest legs of each side, combined.
  const cheapest = (legs: Leg[]) => legs.sort((p, q) => p.cost - q.cost).slice(0, 12);
  for (const o of cheapest(outLegs)) {
    for (const k of cheapest(backLegs)) {
      routes.push({
        cost: o.cost + k.cost + Math.abs(k.y - o.y), gutter: true, lo: Math.min(o.y, k.y), hi: Math.max(o.y, k.y), h: [o.h, k.h], v: [o.v, k.v],
        d: (gx) => `${M} L ${o.x} ${start.y} L ${o.x} ${o.y} L ${gx} ${o.y} L ${gx} ${k.y} L ${k.x} ${k.y} L ${k.x} ${end.y} ${END}`,
      });
    }
  }
  return routes.reduce<Route | null>((best, r) => (best === null || r.cost < best.cost ? r : best), null);
}
