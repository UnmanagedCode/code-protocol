// Dependency-arrow geometry, pure so it is unit-tested without a layout engine
// (happy-dom has none; the Playwright harness checks the real rendering).

export interface CardBox { top: number; bottom: number; right: number }
export interface Point { x: number; y: number }
export interface ArrowPath { from: string; to: string; d: string; start: Point; end: Point }

/** Extra bow per overlapping span, in px. */
export const BOW_STEP = 6;

/**
 * One cubic curve per edge `[dependency, dependent]`, from the dependency card's right-edge midpoint to
 * the dependent's, bowing right into the gutter. Edges whose vertical spans overlap get increasing bow
 * so their curves stay apart. `gutter` is the first bow. An edge naming an unmeasured card is skipped.
 */
export function arrowPaths(cards: Record<string, CardBox>, edges: readonly (readonly [string, string])[], { gutter = 12 }: { gutter?: number } = {}): ArrowPath[] {
  const measured = edges
    .filter(([from, to]) => cards[from] && cards[to])
    .map(([from, to]) => {
      const a = cards[from]!;
      const b = cards[to]!;
      const start = { x: a.right, y: (a.top + a.bottom) / 2 };
      const end = { x: b.right, y: (b.top + b.bottom) / 2 };
      return { from, to, start, end, lo: Math.min(start.y, end.y), hi: Math.max(start.y, end.y) };
    })
    .sort((p, q) => p.lo - q.lo || p.hi - q.hi);

  const placed: { lo: number; hi: number; level: number }[] = [];
  const paths = measured.map((e) => {
    const taken = new Set(placed.filter((p) => p.lo <= e.hi && e.lo <= p.hi).map((p) => p.level));
    let level = 0;
    while (taken.has(level)) level++;
    placed.push({ lo: e.lo, hi: e.hi, level });
    const bow = gutter + level * BOW_STEP;
    const d = `M ${e.start.x} ${e.start.y} C ${e.start.x + bow} ${e.start.y}, ${e.end.x + bow} ${e.end.y}, ${e.end.x} ${e.end.y}`;
    return { from: e.from, to: e.to, d, start: e.start, end: e.end };
  });
  // Back to the caller's edge order.
  return edges.flatMap(([from, to]) => paths.filter((p) => p.from === from && p.to === to));
}
