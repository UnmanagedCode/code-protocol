import { Badge } from '@/components/ui/badge';
import { BlockList, type ColumnState } from '@/components/branch/BranchView';
import { phaseWidth } from '@/components/branch/layoutClasses';
import { layoutPhase, type LayoutPhase } from '@/lib/branchLayout';
import { go } from '@/lib/route';
import { phaseBadge } from '@/lib/statusStyle';
import type { RunView, StepView } from '@/lib/types';
import { cn } from '@/lib/utils';
import { RunStepCard } from './RunStepCard';

/** The layout input from the run's step views (they carry each step's condition and options). */
const layoutInput = (run: RunView): LayoutPhase[] => run.phases.map((p) => ({
  ...(p.when ? { when: p.when } : {}),
  steps: p.steps.map((s) => ({ id: s.id, type: s.type, ...(s.when ? { when: s.when } : {}), ...(s.decision ? { decision: s.decision } : {}) })),
}));

/** One phase of a run: its steps in branch columns, greyed where a decision went the other way. */
export function RunPhaseColumn({ run, k, selectedId }: { run: RunView; k: number; selectedId: string | undefined }) {
  const p = run.phases[k]!;
  const steps = new Map<string, StepView>(run.phases.flatMap((ph) => ph.steps.map((s) => [s.id, s] as const)));
  const layout = layoutPhase(layoutInput(run), k);
  const columnState = (decisionId: string, optionId: string): ColumnState => {
    const d = steps.get(decisionId);
    if (d?.status === 'done') return d.decision?.chosen === optionId ? 'chosen' : 'skipped';
    return d?.status === 'skipped' ? 'skipped' : 'pending';
  };
  const skipped = p.status === 'skipped';
  return (
    <section
      aria-label={`Phase: ${p.title}`}
      data-phase-id={p.id}
      data-phase-status={p.status}
      className={cn('flex shrink-0 flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground', phaseWidth(layout.units), skipped && 'border-dashed border-muted-foreground/80 text-muted-foreground')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{p.title}</h3>
        {skipped && <Badge variant={phaseBadge.skipped}>skipped</Badge>}
      </div>
      {skipped && p.condition && <p className="text-xs">not applicable: {p.condition.decisionTitle} chose {p.condition.optionLabel}</p>}
      <BlockList
        blocks={layout.blocks}
        r={{
          renderStep: (id) => {
            const s = steps.get(id)!;
            return (
              <RunStepCard
                key={s.id}
                step={s}
                waitingOn={s.dependsOn.filter((d) => { const st = steps.get(d)?.status; return st !== 'done' && st !== 'skipped'; })}
                selected={s.id === selectedId}
                onSelect={() => go({ view: 'run', id: run.id, step: s.id })}
              />
            );
          },
          decisionTitle: (id) => steps.get(id)?.title ?? id,
          optionLabel: (id, o) => steps.get(id)?.decision?.options.find((x) => x.id === o)?.label ?? o,
          columnState,
        }}
      />
    </section>
  );
}
