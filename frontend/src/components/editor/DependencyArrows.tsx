import { useId, useLayoutEffect, useState } from 'react';
import { arrowPaths, type ArrowPath, type CardBox } from '@/lib/arrows';
import type { StepDef } from '@/lib/types';

// The column's list container has a `pr-8` (32 px) gutter; a cubic with control offset b peaks at 0.75 b.
const GUTTER_BOW = 8;
const MAX_BOW = 28;

/**
 * The dependency arrows of one phase, drawn over its list container (the `relative` element whose right
 * gutter they bow into). Card boxes are measured relative to that container, so the svg's user space is
 * the container's pixels; every card and every `[data-arrow-obstacle]` (branch headers and footers, step move controls) is
 * measured, so an arrow can route around them. The container is held in state (not a ref object): a child's layout effect runs
 * before its parent's ref is attached, so a ref would be empty on the first mount. SVG attributes only: the CSP allows no inline style. The textual equivalent is
 * each card's "depends on" line.
 */
export function DependencyArrows({ container, steps }: { container: HTMLElement | null; steps: StepDef[] }) {
  const markerId = `arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const edges: [string, string][] = steps.flatMap((s) => s.dependsOn.map((d): [string, string] => [d, s.id]));
  const edgeKey = edges.map((e) => e.join('>')).join(',') + '|' + steps.map((s) => s.id).join(',');
  const [paths, setPaths] = useState<ArrowPath[]>([]);

  useLayoutEffect(() => {
    if (!container) return;
    const measure = () => {
      const origin = container.getBoundingClientRect();
      const boxOf = (el: Element): CardBox => {
        const r = el.getBoundingClientRect();
        return { top: r.top - origin.top, bottom: r.bottom - origin.top, right: r.right - origin.left, left: r.left - origin.left };
      };
      const boxes: Record<string, CardBox> = {};
      container.querySelectorAll<HTMLElement>('[data-step-id]').forEach((el) => { boxes[el.dataset.stepId!] = boxOf(el); });
      const obstacles = [...container.querySelectorAll('[data-arrow-obstacle]')].map(boxOf);
      setPaths(arrowPaths(boxes, edges, { gutter: GUTTER_BOW, maxBow: MAX_BOW, obstacles }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
    // `edges` is derived from `steps`; edgeKey changes exactly when the edges or the cards do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, edgeKey]);

  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible text-muted-foreground">
      <defs>
        <marker id={markerId} markerWidth="9" markerHeight="9" refX="9" refY="4.5" orient="auto" markerUnits="userSpaceOnUse">
          <path d="M0,0 L9,4.5 L0,9 z" fill="currentColor" />
        </marker>
      </defs>
      {paths.map((p) => (
        <path key={`${p.from}>${p.to}`} data-from={p.from} data-to={p.to} d={p.d} fill="none" stroke="currentColor" strokeWidth="1.5" markerEnd={`url(#${markerId})`} />
      ))}
    </svg>
  );
}
