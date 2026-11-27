// Dependency-arrow geometry, pure so it is unit-tested without a layout engine
// (happy-dom has none; the Playwright harness checks the real rendering).

/** A box in the container's pixels. `left` defaults to -Infinity (a box reaching the container's left edge). */
export interface CardBox { top: number; bottom: number; right: number; left?: number }
export interface Point { x: number; y: number }
export interface ArrowPath { from: string; to: string; d: string; start: Point; end: Point }

/** Extra bow per overlapping span, in px, when the gutter has room. */
export const BOW_STEP = 6;
/**
 * Offsets, in px, of a routed segment from the edge of the box it runs beside: lanes in the `gap-2` gap the layout
 * leaves between cards, grid cells, rows and controls.
 */
const LANES = [4, 2, 6];
/** Concurrent parallel segments of unrelated arrows closer than this, centre to centre, in px, read as one line. */
export const MIN_SEPARATION = 4;
/** The length, in px, a route may grow to avoid running along an unrelated arrow. */
const SHARE_PENALTY = 240;
/** Channels tried per drop (nearest first), and gutter legs combined per side: they bound the work per edge. */
const CHANNELS_PER_DROP = 16;
const LEGS_PER_SIDE = 6;
/** Edges routed per call; past it every further edge that needs routing is drawn as the fallback curve. */
export const MAX_ROUTED = 300;
/** Span tile of the placed-segment index, in px. */
const TILE = 64;

interface Box { l: number; r: number; t: number; b: number }
/** A placed axis-parallel segment at x (vertical) or y (horizontal) = `at`, spanning [lo, hi], of edge `ends`. */
interface Seg { at: number; lo: number; hi: number; ends: readonly [string, string] }
interface Route { cost: number; gutter: boolean; lo: number; hi: number; d: (gutterX: number) => string; h: Seg[]; v: Seg[] }
const boxOf = (c: CardBox): Box => ({ l: c.left ?? -Infinity, r: c.right, t: c.top, b: c.bottom });
// Whether a box's interior meets the axis-aligned segment, or the box, [x1,x2]×[y1,y2].
const hits = (c: Box, x1: number, x2: number, y1: number, y2: number) =>
  Math.min(x1, x2) < c.r && Math.max(x1, x2) > c.l && Math.min(y1, y2) < c.b && Math.max(y1, y2) > c.t;

/** Placed segments bucketed by coordinate and by span tile, so a conflict check reads only the segments near it. */
class SegIndex {
  private buckets = new Map<number, Seg[]>();
  // A numeric key per (coordinate band, span tile); spans stay far below 4096 tiles.
  private static key = (band: number, tile: number) => band * 4096 + tile;
  add(s: Seg) {
    const band = Math.floor(s.at / MIN_SEPARATION);
    for (let t = Math.floor(s.lo / TILE), last = Math.floor(s.hi / TILE); t <= last; t++) {
      const key = SegIndex.key(band, t);
      const list = this.buckets.get(key);
      if (list) list.push(s);
      else this.buckets.set(key, [s]);
    }
  }
  /** Whether an arrow with no end in common placed a parallel segment within MIN_SEPARATION of `s`, overlapping it. */
  conflicts(s: Seg): boolean {
    const band = Math.floor(s.at / MIN_SEPARATION);
    const [e0, e1] = s.ends;
    for (let t = Math.floor(s.lo / TILE), last = Math.floor(s.hi / TILE); t <= last; t++) {
      for (let i = band - 1; i <= band + 1; i++) {
        const list = this.buckets.get(SegIndex.key(i, t));
        if (!list) continue;
        for (const p of list) {
          if (Math.abs(p.at - s.at) >= MIN_SEPARATION || Math.min(p.hi, s.hi) - Math.max(p.lo, s.lo) <= 1) continue;
          if (p.ends[0] !== e0 && p.ends[0] !== e1 && p.ends[1] !== e0 && p.ends[1] !== e1) return true;
        }
      }
    }
    return false;
  }
}

/**
 * One path per edge `[dependency, dependent]`, from the dependency card's right-edge midpoint to the dependent's.
 *
 * - Two cards with the same right edge and nothing else in between (a plain column) get a cubic bowing right into the
 *   gutter; it never enters either card.
 * - Otherwise the path is routed orthogonally around every card and every `obstacles` box (column headers, editor
 *   controls), its own two cards included, so it meets them only at their right-edge midpoints. The candidates are a
 *   vertical beside both cards, a Z through a horizontal channel, and a detour through the gutter right of everything,
 *   each in a lane (`LANES`, and `MIN_SEPARATION`-spaced lanes in the gutter); the cheapest candidate wins. A segment
 *   closer than `MIN_SEPARATION` to an overlapping parallel segment of an arrow with no end in common costs
 *   `SHARE_PENALTY`, so unrelated arrows stay apart; arrows sharing a card may form a trunk.
 * - When no candidate is clear the cubic is drawn as a fallback, and may cross.
 *
 * The work per edge is bounded (`CHANNELS_PER_DROP`, `LEGS_PER_SIDE`, lookups precomputed once per call, an index of
 * placed segments), and at most `MAX_ROUTED` edges are routed per call; the rest that need routing get the fallback
 * curve. Curves whose spans overlap get increasing bow: `gutter` is the first bow; with
 * `maxBow` the bows are compressed into [gutter, maxBow], so a heavy fan-in stays inside the column's gutter. An edge
 * naming an unmeasured card is skipped.
 */
export function arrowPaths(
  cards: Record<string, CardBox>,
  edges: readonly (readonly [string, string])[],
  { gutter = 12, maxBow, obstacles = [] }: { gutter?: number; maxBow?: number; obstacles?: readonly CardBox[] } = {},
): ArrowPath[] {
  const byId = new Map(Object.entries(cards).map(([id, c]) => [id, boxOf(c)]));
  const obs = [...byId.values(), ...obstacles.map(boxOf)];
  const edgeRight = Math.max(...obs.map((o) => o.r));
  const router = makeRouter(obs, edgeRight, gutter, maxBow ?? gutter + 5 * MIN_SEPARATION);
  let budget = MAX_ROUTED;
  const routed = edges
    .filter(([from, to]) => byId.has(from) && byId.has(to))
    .map(([from, to]) => {
      const a = byId.get(from)!;
      const b = byId.get(to)!;
      const start = { x: a.r, y: (a.t + a.b) / 2 };
      const end = { x: b.r, y: (b.t + b.b) / 2 };
      // The cubic stays inside the hull of its control points, which starts at the shared right edge.
      const curveFree = Math.abs(a.r - b.r) < 0.5 && !obs.some((o) => o !== a && o !== b && hits(o, a.r, edgeRight + (maxBow ?? gutter), start.y, end.y));
      const curve: Route = {
        cost: 0, gutter: true, lo: Math.min(start.y, end.y), hi: Math.max(start.y, end.y), h: [], v: [],
        d: (x) => { const bow = x - edgeRight; return `M ${start.x} ${start.y} C ${start.x + bow} ${start.y}, ${end.x + bow} ${end.y}, ${end.x} ${end.y}`; },
      };
      const route = (curveFree || budget <= 0 ? curve : (budget--, router.route(a, b, start, end, [from, to]))) ?? curve;
      router.place(route);
      return { from, to, start, end, route };
    });

  const curves = routed.filter((e) => e.route.gutter).sort((p, q) => p.route.lo - q.route.lo || p.route.hi - q.route.hi);
  const placed: { lo: number; hi: number; level: number }[] = [];
  const levels = new Map(curves.map((e) => {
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
 * The orthogonal router over one fixed set of boxes `obs` (every card and obstacle). Each route stays out of all of
 * them, its own two cards included. `place` records a chosen route's segments for the sharing penalty.
 */
function makeRouter(obs: Box[], edgeRight: number, gutter: number, maxBow: number) {
  const channels = [...new Set(obs.flatMap((o) => LANES.flatMap((k) => [o.t - k, o.b + k])))].sort((p, q) => p - q);
  const gutterLanes: number[] = [];
  for (let x = gutter; x <= maxBow + 1e-9; x += MIN_SEPARATION) gutterLanes.push(edgeRight + x);
  const lines = new Map<number, Box[]>();
  // The boxes a horizontal line at y passes through.
  const onLine = (y: number) => lines.get(y) ?? lines.set(y, obs.filter((o) => o.t < y && y < o.b)).get(y)!;
  const clearH = (y: number, x1: number, x2: number) => !onLine(y).some((o) => Math.min(x1, x2) < o.r && Math.max(x1, x2) > o.l);
  // The span a vertical drop at x from y0 can reach without entering a box: [up, down], or null when x at y0 is inside one.
  const reaches = new Map<string, [number, number] | null>();
  const reach = (x: number, y0: number): [number, number] | null => {
    const key = `${x},${y0}`;
    if (reaches.has(key)) return reaches.get(key)!;
    const span = reachOf(x, y0);
    reaches.set(key, span);
    return span;
  };
  const reachOf = (x: number, y0: number): [number, number] | null => {
    let up = -Infinity;
    let down = Infinity;
    for (const o of obs) {
      if (!(o.l < x && x < o.r)) continue;
      if (o.b <= y0) up = Math.max(up, o.b);
      else if (o.t >= y0) down = Math.min(down, o.t);
      else return null;
    }
    return [up, down];
  };
  // The lanes in the gap right of a card at height y0 (bounded by the next box to its right, or the gutter).
  const laneCache = new Map<string, number[]>();
  const lanes = (c: Box, y0: number) => {
    const key = `${c.r},${y0}`;
    return laneCache.get(key) ?? laneCache.set(key, lanesOf(c, y0)).get(key)!;
  };
  const lanesOf = (c: Box, y0: number) => {
    const next = Math.min(edgeRight + gutter, ...onLine(y0).filter((o) => o.l >= c.r).map((o) => o.l));
    const xs = LANES.map((k) => c.r + k).filter((x) => x < next - 1);
    return xs.length > 0 ? xs : [(c.r + next) / 2];
  };
  // The CHANNELS_PER_DROP channels nearest y0 inside [lo, hi].
  const near = (y0: number, [lo, hi]: [number, number]) => {
    let j = 0;
    for (let hi = channels.length; j < hi;) { const m = (j + hi) >> 1; if (channels[m]! < y0) j = m + 1; else hi = m; }
    let i = j - 1;
    const out: number[] = [];
    while (out.length < CHANNELS_PER_DROP) {
      const up = i >= 0 && channels[i]! >= lo ? channels[i]! : undefined;
      const down = j < channels.length && channels[j]! <= hi ? channels[j]! : undefined;
      if (up === undefined && down === undefined) break;
      if (down === undefined || (up !== undefined && y0 - up <= down - y0)) { out.push(up!); i--; } else { out.push(down); j++; }
    }
    return out;
  };
  const hIndex = new SegIndex();
  const vIndex = new SegIndex();

  function route(a: Box, b: Box, start: Point, end: Point, ends: readonly [string, string]): Route | null {
    const seg = (at: number, p: number, q: number): Seg => ({ at, lo: Math.min(p, q), hi: Math.max(p, q), ends });
    const penalty = (h: Seg[], v: Seg[]) => (h.some((x) => hIndex.conflicts(x)) || v.some((x) => vIndex.conflicts(x)) ? SHARE_PENALTY : 0);
    const M = `M ${start.x} ${start.y}`;
    const END = `L ${end.x} ${end.y}`;
    let best: Route | null = null;
    const bound = () => (best === null ? Infinity : best.cost);
    const offer = (r: Route) => { if (r.cost < bound()) best = r; };
    // The sharing penalty is only looked up for a candidate that could still win.
    const plain = (len: number, h: Seg[], v: Seg[], d: string) => {
      if (len >= bound()) return;
      offer({ cost: len + penalty(h, v), gutter: false, lo: 0, hi: 0, h, v, d: () => d });
    };

    // 1. A vertical in a lane right of the farther-right card, joined by straight stubs.
    for (const x of a.r >= b.r ? lanes(a, start.y) : lanes(b, end.y)) {
      const span = reach(x, start.y);
      if (!span || end.y < span[0] || end.y > span[1] || !clearH(start.y, a.r, x) || !clearH(end.y, b.r, x)) continue;
      plain((x - a.r) + (x - b.r) + Math.abs(end.y - start.y), [], [seg(x, start.y, end.y)], `${M} L ${x} ${start.y} L ${x} ${end.y} ${END}`);
    }
    const sides = (c: Box, y0: number) => lanes(c, y0).flatMap((x) => { const span = reach(x, y0); return span ? [{ x, span }] : []; });
    const outs = sides(a, start.y);
    const backs = sides(b, end.y);
    interface Leg { y: number; x: number; cost: number; h: Seg; v: Seg }
    const outLegs: Leg[] = [];
    const backLegs: Leg[] = [];
    for (const o of outs) {
      for (const y of near(start.y, o.span)) {
        const out = (o.x - a.r) + Math.abs(y - start.y);
        // 2. A Z: drop beside the dependency, across a channel, drop beside the dependent.
        for (const t of backs) {
          if (y < t.span[0] || y > t.span[1] || !clearH(y, o.x, t.x)) continue;
          plain(out + Math.abs(t.x - o.x) + Math.abs(end.y - y) + (t.x - b.r), [seg(y, o.x, t.x)], [seg(o.x, start.y, y), seg(t.x, y, end.y)],
            `${M} L ${o.x} ${start.y} L ${o.x} ${y} L ${t.x} ${y} L ${t.x} ${end.y} ${END}`);
        }
        if (clearH(y, o.x, edgeRight + 1)) {
          const h = seg(y, o.x, edgeRight);
          const v = seg(o.x, start.y, y);
          outLegs.push({ y, x: o.x, h, v, cost: out + (edgeRight + gutter - o.x) + penalty([h], [v]) });
        }
      }
    }
    for (const t of backs) {
      for (const y of near(end.y, t.span)) {
        if (!clearH(y, t.x, edgeRight + 1)) continue;
        const h = seg(y, t.x, edgeRight);
        const v = seg(t.x, y, end.y);
        backLegs.push({ y, x: t.x, h, v, cost: (edgeRight + gutter - t.x) + Math.abs(end.y - y) + (t.x - b.r) + penalty([h], [v]) });
      }
    }
    // 3. Out to the gutter along one channel, down the first free gutter lane, back along another channel.
    const cheapest = (legs: Leg[]) => legs.sort((p, q) => p.cost - q.cost).slice(0, LEGS_PER_SIDE);
    const backBest = cheapest(backLegs);
    for (const o of cheapest(outLegs)) {
      for (const k of backBest) {
        if (o.cost + k.cost + Math.abs(k.y - o.y) >= bound()) continue;
        const X = gutterLanes.find((x) => !vIndex.conflicts(seg(x, o.y, k.y)));
        const gx = X ?? gutterLanes[0]!;
        const d = `${M} L ${o.x} ${start.y} L ${o.x} ${o.y} L ${gx} ${o.y} L ${gx} ${k.y} L ${k.x} ${k.y} L ${k.x} ${end.y} ${END}`;
        offer({
          cost: o.cost + k.cost + Math.abs(k.y - o.y) + (gx - edgeRight - gutter) + (X === undefined ? SHARE_PENALTY : 0),
          gutter: false, lo: 0, hi: 0, h: [{ ...o.h, hi: gx }, { ...k.h, hi: gx }], v: [o.v, k.v, seg(gx, o.y, k.y)], d: () => d,
        });
      }
    }
    return best;
  }

  return {
    route,
    place(r: Route) {
      for (const s of r.h) hIndex.add(s);
      for (const s of r.v) vIndex.add(s);
    },
  };
}
