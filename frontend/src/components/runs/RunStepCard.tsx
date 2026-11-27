import { LockIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { STEP_TYPE_INFO } from '@/lib/stepTypes';
import { stepBadge } from '@/lib/statusStyle';
import type { StepView } from '@/lib/types';
import { cn } from '@/lib/utils';

export function RunStepCard({ step, waitingOn, selected, onSelect }: { step: StepView; waitingOn: string[]; selected: boolean; onSelect: () => void }) {
  // A skipped step looks like a locked one: it will never be worked on.
  const greyed = step.locked || step.status === 'skipped';
  return (
    <button
      type="button"
      data-step-id={step.id}
      data-status={step.status}
      data-locked={step.locked ? 'true' : undefined}
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'grid w-full min-w-0 gap-1 rounded-md border bg-background p-2 text-left text-sm hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none',
        selected && 'border-primary bg-accent',
        greyed && 'border-dashed text-muted-foreground',
        greyed && !selected && 'border-muted-foreground/80',
      )}
    >
      <span className="font-medium break-words">{step.title}</span>
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary">{STEP_TYPE_INFO[step.type].label}</Badge>
        <Badge variant={stepBadge[step.status]}>{step.status}</Badge>
        {step.locked && step.status !== 'locked' && <span className="flex items-center gap-1 text-xs text-muted-foreground"><LockIcon className="size-3" aria-hidden />locked</span>}
      </span>
      {step.status === 'skipped' && step.condition && <span className="text-xs">not applicable: {step.condition.decisionTitle} chose {step.condition.optionLabel}</span>}
      {step.status === 'pending' && step.condition && <span className="text-xs text-muted-foreground">waiting on decision: {step.condition.decisionTitle}</span>}
      {step.decision?.chosen && <span className="text-xs">chose: {step.decision.options.find((o) => o.id === step.decision!.chosen)?.label ?? step.decision.chosen}</span>}
      {!step.depsDone && waitingOn.length > 0 && <span className="text-xs text-muted-foreground">waiting on: {waitingOn.join(', ')}</span>}
    </button>
  );
}
