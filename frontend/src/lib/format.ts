import type { Actor } from './types.ts';

/** `human`, `conductor c0nd0001`, … */
export const who = (a: Actor | null | undefined): string => (a ? (a.sessionId ? `${a.kind} ${a.sessionId}` : a.kind) : 'unknown');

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

/** `project/worktree`, `project`, or `no target`. */
export const target = (project: string | null | undefined, worktree: string | null | undefined): string =>
  (project ? (worktree ? `${project}/${worktree}` : project) : 'no target');
