// Dependency-arrow geometry, pure so it is unit-tested without a layout engine
// (happy-dom has none; the Playwright harness checks the real rendering).

/** A card's box in the container's pixels. `left` defaults to -Infinity (a card reaching the container's left edge). */
export interface CardBox { top: number; bottom: number; right: number; left?: number }
export interface Point { x: number; y: number }
export interface ArrowPath { from: string; to: string; d: string; start: Point; end: Point }

/** Extra bow per overlapping span, in px, when the gutter has room. */
export const BOW_STEP = 6;
/** How far off a card's edge a routed arrow runs: inside the gap beside or between cards. */
const CLEAR = 3;

interface Box { l: number; r: number; t: number; b: number }
const boxOf = (c: CardBox): Box => ({ l: c.left ?? -Infinity, r: c.right, t: c.top, b: c.bottom });
// Whether a card's interior meets the axis-aligned segment, or the box, [x1,x2]×[y1,y2].
const hits = (c: Box, x1: number, x2: number, y1: number, y2: number) =>
  Math.min(x1, x2) < c.r && Math.max(x1, x2) > c.l && Math.min(y1, y2) < c.b && Math.max(y1, y2) > c.t;

/**
 * One path per edge `[dependency, dependent]`, from the dependency card's right-edge midpoint to the dependent's.
 * When no other card lies in the box between the two right edges and the gutter, it is a cubic bowing right into the
 * gutter. Otherwise (a card in another branch column is in the way) it is routed orthogonally: out into the gap
 * beside the dependency, along a horizontal channel clear of every card to the gutter right of all cards, then back
 * along a clear channel by the dependent and into its right edge. No path crosses a card other than its two ends.
 * Edges whose vertical spans in the gutter overlap get increasing bow so they stay apart. `gutter` is the first bow;
 * with `maxBow` the bows are compressed into [gutter, maxBow], so a heavy fan-in stays inside the column's gutter.
 * An edge naming an unmeasured card is skipped.
 */
export function arrowPaths(cards: Record<string, CardBox>, edges: readonly (readonly [string, string])[], { gutter = 12, maxBow }: { gutter?: number; maxBow?: number } = {}): ArrowPath[] {
  const all = Object.entries(cards).map(([id, c]) => ({ id, box: boxOf(c) }));
  const edgeRight = Math.max(...all.map((c) => c.box.r));
  const measured = edges
    .filter(([from, to]) => cards[from] && cards[to])
    .map(([from, to]) => {
      const a = boxOf(cards[from]!);
      const b = boxOf(cards[to]!);
      const start = { x: a.r, y: (a.t + a.b) / 2 };
      const end = { x: b.r, y: (b.t + b.b) / 2 };
      const others = all.filter((c) => c.id !== from && c.id !== to).map((c) => c.box);
      // The cubic stays inside the hull of its control points.
      const curveFree = !others.some((o) => hits(o, Math.min(a.r, b.r), edgeRight + (maxBow ?? gutter), start.y, end.y));
      const route = curveFree ? null : routeAround(a, b, start, end, others, edgeRight);
      const lo = route ? Math.min(route.c1, route.c2) : Math.min(start.y, end.y);
      const hi = route ? Math.max(route.c1, route.c2) : Math.max(start.y, end.y);
      return { from, to, start, end, route, lo, hi };
    })
    .sort((p, q) => p.lo - q.lo || p.hi - q.hi);

  const placed: { lo: number; hi: number; level: number }[] = [];
  const levels = measured.map((e) => {
    const taken = new Set(placed.filter((p) => p.lo <= e.hi && e.lo <= p.hi).map((p) => p.level));
    let level = 0;
    while (taken.has(level)) level++;
    placed.push({ lo: e.lo, hi: e.hi, level });
    return level;
  });
  const top = Math.max(0, ...levels);
  const step = maxBow !== undefined && top > 0 ? Math.min(BOW_STEP, Math.max(0, maxBow - gutter) / top) : BOW_STEP;
  const paths = measured.map((e, i) => {
    const bow = gutter + levels[i]! * step;
    const { start: s, end: t, route: r } = e;
    const d = r
      ? `M ${s.x} ${s.y} L ${r.xs} ${s.y} L ${r.xs} ${r.c1} L ${edgeRight + bow} ${r.c1} L ${edgeRight + bow} ${r.c2} L ${r.xt} ${r.c2} L ${r.xt} ${t.y} L ${t.x} ${t.y}`
      : `M ${s.x} ${s.y} C ${s.x + bow} ${s.y}, ${t.x + bow} ${t.y}, ${t.x} ${t.y}`;
    return { from: e.from, to: e.to, d, start: s, end: t };
  });
  // Back to the caller's edge order.
  return edges.flatMap(([from, to]) => paths.filter((p) => p.from === from && p.to === to));
}

/**
 * The orthogonal route of an edge whose cubic would cross a card: the x of the drop beside each end (in the gap right
 * of the card) and the y of the clear horizontal channel each end reaches the gutter by. Null when no channel is
 * clear (the caller then keeps the cubic).
 */
function routeAround(a: Box, b: Box, start: Point, end: Point, others: Box[], edgeRight: number) {
  const beside = (c: Box, y: number) => {
    const next = Math.min(edgeRight + 2 * CLEAR, ...others.filter((o) => o.l >= c.r && y > o.t && y < o.b).map((o) => o.l));
    return c.r + Math.min(CLEAR + 1, (next - c.r) / 2);
  };
  const candidates = [...new Set([a, b, ...others].flatMap((o) => [o.t - CLEAR, o.b + CLEAR]))];
  // The nearest y (toward `toward` first) reachable by a vertical drop at x from y0 and clear to the gutter.
  const channel = (x: number, y0: number, toward: number) => candidates
    .filter((y) => !others.some((o) => hits(o, x, x, y0, y) || hits(o, x, edgeRight + 1, y, y)))
    .sort((p, q) => Math.abs(p - y0) - Math.abs(q - y0) || Math.abs(p - toward) - Math.abs(q - toward))[0];
  const xs = beside(a, start.y);
  const xt = beside(b, end.y);
  const c1 = channel(xs, start.y, end.y);
  const c2 = channel(xt, end.y, start.y);
  return c1 === undefined || c2 === undefined ? null : { xs, xt, c1, c2 };
}
