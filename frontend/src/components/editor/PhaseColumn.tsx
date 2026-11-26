import { useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { addStep, moveStep, movePhase, removePhase, setPhase, type Draft } from '@/lib/draft';
import type { GroupedErrors } from '@/lib/validationErrors';
import { DependencyArrows } from './DependencyArrows';
import { StepCard } from './StepCard';

export function PhaseColumn({ draft, pi, selectedId, errors, onChange, onSelect }: {
  draft: Draft;
  pi: number;
  selectedId: string | null;
  errors: GroupedErrors;
  onChange: (d: Draft) => void;
  onSelect: (stepId: string) => void;
}) {
  const phase = draft.phases[pi]!;
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const phaseErrors = errors.forPhase(pi);
  return (
    <section aria-label={`Phase: ${phase.title}`} data-phase-id={phase.id} className="flex w-72 shrink-0 flex-col gap-3 rounded-lg border bg-card p-3 text-card-foreground">
      <div className="grid gap-2">
        <Input aria-label="Phase title" value={phase.title} onChange={(e) => onChange(setPhase(draft, pi, { title: e.target.value }))} />
        <div className="flex items-center gap-1">
          <Input aria-label="Phase id" className="h-8 font-mono text-xs" value={phase.id} onChange={(e) => onChange(setPhase(draft, pi, { id: e.target.value }))} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Move phase left" disabled={pi === 0} onClick={() => onChange(movePhase(draft, pi, -1))}><ArrowLeftIcon /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Move phase right" disabled={pi === draft.phases.length - 1} onClick={() => onChange(movePhase(draft, pi, 1))}><ArrowRightIcon /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Delete phase" disabled={draft.phases.length === 1} onClick={() => onChange(removePhase(draft, pi))}><Trash2Icon /></Button>
        </div>
        {phaseErrors.map((m, i) => <p key={i} className="text-xs text-destructive">{m}</p>)}
      </div>
      <div ref={setList} className="relative flex flex-col gap-2 pr-8">
        <DependencyArrows container={list} steps={phase.steps} />
        {phase.steps.map((s, si) => (
          <StepCard
            key={s.id}
            step={s}
            selected={s.id === selectedId}
            errors={errors.forStep(pi, si)}
            canMoveUp={si > 0}
            canMoveDown={si < phase.steps.length - 1}
            onSelect={() => onSelect(s.id)}
            onMove={(delta) => onChange(moveStep(draft, pi, si, delta))}
          />
        ))}
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => onChange(addStep(draft, pi))}><PlusIcon />Add step</Button>
    </section>
  );
}
