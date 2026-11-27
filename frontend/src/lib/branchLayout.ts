import type { Condition, DecisionOption, StepType } from './types.ts';

// The branch-column layout of one phase, shared by the editor and the run view. A decision's branches are columns,
// one per option; a step conditioned on that decision sits in the columns of the options it names, and steps
// without a condition run full width. Pure: the components map it to grid classes.

export interface LayoutStep { id: string; type: StepType; when?: Condition; decision?: { options: DecisionOption[] } }
export interface LayoutPhase { when?: Condition; steps: LayoutStep[] }

export type Block =
  | { kind: 'step'; stepId: string }
  | {
    kind: 'branch';
    decisionId: string;
    /** The decision sits in an earlier phase; the block names it in a header. */
    foreign: boolean;
    /** Option ids in display order (definition order when there is a conflict). */
    columns: string[];
    /** null: laid out in columns. Otherwise the multi-option cells no column order keeps side by side; every cell is then its own full-width row. */
    conflict: string[] | null;
    rows: Cell[][];
    units: number;
  };
/** A block placed in a branch: from 0-based column `col`, `span` columns wide, covering the option ids `options`. */
export interface Cell { col: number; span: number; options: string[]; block: Block }
export interface PhaseLayout { blocks: Block[]; units: number }

/**
 * The first order of `optionIds` (permutations in lexicographic order of definition index, starting from the
 * identity) in which every span's options are adjacent, or null when no order is.
 */
export function columnOrder(optionIds: string[], spans: string[][]): string[] | null {
  const sets = spans.map((s) => [...new Set(s.filter((o) => optionIds.includes(o)))]).filter((s) => s.length >= 2);
  const fits = (order: string[]) => sets.every((s) => {
    const at = s.map((o) => order.indexOf(o));
    return Math.max(...at) - Math.min(...at) + 1 === s.length;
  });
  const used = new Array<boolean>(optionIds.length).fill(false);
  const order: string[] = [];
  const search = (): string[] | null => {
    if (order.length === optionIds.length) return fits(order) ? [...order] : null;
    for (let i = 0; i < optionIds.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      order.push(optionIds[i]!);
      const found = search();
      order.pop();
      used[i] = false;
      if (found) return found;
    }
    return null;
  };
  return search();
}

interface Placed { decision: string; options: string[] }
interface Item { key: number; options: string[] | null; block: () => Block; label: string }

export function layoutPhase(phases: LayoutPhase[], pi: number): PhaseLayout {
  const index = new Map<string, { pi: number; si: number; step: LayoutStep }>();
  phases.forEach((p, k) => p.steps.forEach((s, j) => { if (!index.has(s.id)) index.set(s.id, { pi: k, si: j, step: s }); }));
  const steps = phases[pi]!.steps;
  const optionIds = (s: LayoutStep) => s.decision?.options.map((o) => o.id) ?? [];

  // A condition that names an earlier decision and at least one of its options; anything else renders full width
  // (the server reports it on save).
  const placement = (w: Condition | undefined, k: number, j: number): Placed | null => {
    if (!w) return null;
    const t = index.get(w.step);
    if (!t || t.step.type !== 'decision' || !(t.pi < k || (t.pi === k && t.si < j))) return null;
    const options = optionIds(t.step).filter((o) => w.options.includes(o));
    return options.length > 0 ? { decision: w.step, options } : null;
  };
  const container = steps.map((s, si) => placement(s.when, pi, si));

  // Branch blocks: every decision of this phase, and every earlier decision some step here is placed under.
  const local = steps.filter((s) => s.type === 'decision').map((s) => s.id);
  const foreign = [...new Set(container.flatMap((c) => (c && index.get(c.decision)!.pi !== pi ? [c.decision] : [])))];
  // Where each branch block sits: a local one under its decision's own placement; a foreign one under its
  // decision's condition when that block is here too.
  const parent = new Map<string, Placed | null>();
  for (const id of local) parent.set(id, container[index.get(id)!.si]!);
  for (const id of foreign) {
    const t = index.get(id)!;
    const up = placement(t.step.when, t.pi, t.si);
    parent.set(id, up && foreign.includes(up.decision) ? up : null);
  }

  const within = (holder: string | null) => (c: Placed | null) => (c?.decision ?? null) === holder;
  // The first step index a block holds (its sort key when foreign).
  const firstSi = (decision: string): number => Math.min(
    ...steps.flatMap((_, si) => (within(decision)(container[si]!) ? [si] : [])),
    ...local.filter((id) => within(decision)(parent.get(id)!)).map((id) => index.get(id)!.si + 0.5),
    ...foreign.filter((id) => within(decision)(parent.get(id)!)).map(firstSi),
  );
  const items = (holder: string | null): Item[] => {
    const out: Item[] = [];
    steps.forEach((s, si) => {
      const c = container[si]!;
      if (within(holder)(c)) out.push({ key: si, options: c?.options ?? null, block: () => ({ kind: 'step', stepId: s.id }), label: s.id });
    });
    for (const id of [...local, ...foreign]) {
      const p = parent.get(id)!;
      if (!within(holder)(p)) continue;
      const isLocal = local.includes(id);
      out.push({ key: isLocal ? index.get(id)!.si + 0.5 : firstSi(id), options: p?.options ?? null, block: () => branch(id, !isLocal), label: id });
    }
    return out.sort((a, b) => a.key - b.key);
  };

  const unitsOf = (b: Block) => (b.kind === 'step' ? 1 : b.units);
  function branch(decisionId: string, isForeign: boolean): Block {
    const defined = optionIds(index.get(decisionId)!.step);
    const children = items(decisionId);
    const multi = children.filter((c) => c.options!.length >= 2);
    const order = columnOrder(defined, multi.map((c) => c.options!));
    const columns = order ?? defined;
    const rows: Cell[][] = [];
    if (order === null) {
      for (const c of children) rows.push([{ col: 0, span: columns.length, options: c.options!, block: c.block() }]);
      const units = Math.max(1, ...rows.map((r) => unitsOf(r[0]!.block)));
      return { kind: 'branch', decisionId, foreign: isForeign, columns, conflict: multi.map((c) => c.label), rows, units };
    }
    const height = new Array<number>(columns.length).fill(0);
    let widest = 1;
    for (const c of children) {
      const at = c.options!.map((o) => columns.indexOf(o));
      const lo = Math.min(...at);
      const hi = Math.max(...at);
      const row = Math.max(...height.slice(lo, hi + 1));
      for (let k = lo; k <= hi; k++) height[k] = row + 1;
      const cell: Cell = { col: lo, span: hi - lo + 1, options: c.options!, block: c.block() };
      (rows[row] ??= []).push(cell);
      widest = Math.max(widest, Math.ceil(unitsOf(cell.block) / cell.span));
    }
    return { kind: 'branch', decisionId, foreign: isForeign, columns, conflict: null, rows: rows.filter(Boolean), units: columns.length * widest };
  }

  const blocks = items(null).map((i) => i.block());
  return { blocks, units: Math.max(1, ...blocks.map(unitsOf)) };
}
