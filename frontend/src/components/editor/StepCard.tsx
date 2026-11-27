import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { STEP_TYPE_INFO } from '@/lib/stepTypes';
import type { StepDef } from '@/lib/types';
import { cn } from '@/lib/utils';

export function StepCard({ step, condition, selected, errors, canMoveUp, canMoveDown, onSelect, onMove }: {
  step: StepDef;
  /** The step's condition as text (`when <decision> = <labels>`), or null. */
  condition: string | null;
  selected: boolean;
  errors: string[];
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSelect: () => void;
  onMove: (delta: -1 | 1) => void;
}) {
  return (
    <div className="flex items-stretch gap-1">
      <div data-arrow-obstacle className="flex shrink-0 flex-col justify-center">
        <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label={`Move step ${step.id} up`} disabled={!canMoveUp} onClick={() => onMove(-1)}><ArrowUpIcon /></Button>
        <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label={`Move step ${step.id} down`} disabled={!canMoveDown} onClick={() => onMove(1)}><ArrowDownIcon /></Button>
      </div>
      <button
        type="button"
        data-step-id={step.id}
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          'grid min-w-0 flex-1 gap-1 rounded-md border bg-background p-2 text-left text-sm hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none',
          selected && 'border-primary bg-accent',
          errors.length > 0 && 'border-destructive',
        )}
      >
        <span className="font-medium break-words">{step.title || '(untitled)'}</span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">{STEP_TYPE_INFO[step.type].label}</Badge>
          <span className="font-mono text-xs text-muted-foreground">{step.id}</span>
          {errors.length > 0 && <Badge variant="destructive">{errors.length === 1 ? '1 error' : `${errors.length} errors`}</Badge>}
        </span>
        {condition && <span className="text-xs text-muted-foreground">{condition}</span>}
        {step.decision && (
          <ul aria-label="Options" className="grid gap-0.5 text-xs">
            {step.decision.options.map((o) => <li key={o.id}>• {o.label || o.id}</li>)}
          </ul>
        )}
        {step.dependsOn.length > 0 && <span className="text-xs text-muted-foreground">depends on: {step.dependsOn.join(', ')}</span>}
        {errors.map((m, i) => <span key={i} className="text-xs text-destructive">{m}</span>)}
      </button>
    </div>
  );
}
