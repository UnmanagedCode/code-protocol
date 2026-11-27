import type { Actor, RunProgress } from './types.ts';

/** `human`, `conductor c0nd0001`, … */
export const who = (a: Actor | null | undefined): string => (a ? (a.sessionId ? `${a.kind} ${a.sessionId}` : a.kind) : 'unknown');

/** `Label · sessionId · status`, tolerating the null label and status the backend may send. */
export const conductorLabel = (c: { sessionId: string; displayLabel: string | null; status: string | null }): string =>
  `${c.displayLabel ?? 'Conductor'} · ${c.sessionId} · ${c.status ?? 'unknown'}`;

/** A local, readable date-time; an unparseable value is shown as written. */
export function when(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : new Date(t).toLocaleString();
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}

/** `<done>/<steps> steps`, plus ` · <n> skipped` when steps were skipped. */
export const stepCount = (p: RunProgress): string => `${p.stepsDone}/${p.steps} steps${p.stepsSkipped > 0 ? ` · ${p.stepsSkipped} skipped` : ''}`;

/** `<complete>/<phases> phases`, plus ` · <n> skipped` when phases were skipped. */
export const phaseCount = (p: RunProgress): string => `${p.phasesComplete}/${p.phases} phases${p.phasesSkipped > 0 ? ` · ${p.phasesSkipped} skipped` : ''}`;

/** `project/worktree`, `project`, or `no target`. */
export const target = (project: string | null | undefined, worktree: string | null | undefined): string =>
  (project ? (worktree ? `${project}/${worktree}` : project) : 'no target');
