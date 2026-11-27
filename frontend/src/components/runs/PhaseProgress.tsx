import { Badge } from '@/components/ui/badge';
import { phaseBadge } from '@/lib/statusStyle';
import type { PhaseView } from '@/lib/types';

/** One chip per phase, in order: title, status, settled (done or skipped)/total steps. */
export function PhaseProgress({ phases }: { phases: PhaseView[] }) {
  return (
    <ol aria-label="Phase progress" className="flex flex-wrap gap-2">
      {phases.map((p) => {
        const done = p.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
        return (
          <li key={p.id} data-phase-id={p.id} data-phase-status={p.status} className="flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-sm text-card-foreground">
            <span className="min-w-0 font-medium">{p.title}</span>
            <Badge variant={phaseBadge[p.status]}>{p.status}</Badge>
            <span data-progress-count className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">{done}/{p.steps.length}</span>
          </li>
        );
      })}
    </ol>
  );
}
