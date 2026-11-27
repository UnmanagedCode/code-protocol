import type { CheckResult, PhaseStatus, StepStatus } from './types.ts';

// The one map from a status to a badge variant (components/ui/badge.tsx).
export type BadgeVariant = 'default' | 'secondary' | 'outline' | 'success' | 'warning' | 'info' | 'destructive' | 'muted';

export const stepBadge: Record<StepStatus, BadgeVariant> = {
  done: 'success',
  'proof-submitted': 'info',
  'in-progress': 'warning',
  open: 'outline',
  locked: 'muted',
  pending: 'muted',
  skipped: 'muted',
};
export const phaseBadge: Record<PhaseStatus, BadgeVariant> = { complete: 'success', active: 'info', locked: 'muted', skipped: 'muted' };
export const checkBadge: Record<CheckResult['status'], BadgeVariant> = { passed: 'success', failed: 'destructive', running: 'warning' };
export const runBadge: Record<'active' | 'done', BadgeVariant> = { active: 'info', done: 'success' };
