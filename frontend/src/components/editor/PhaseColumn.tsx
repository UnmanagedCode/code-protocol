import { useId, useState } from 'react';
import { ArrowLeftIcon, ArrowRightIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { BlockList } from '@/components/branch/BranchView';
import { phaseWidth } from '@/components/branch/layoutClasses';
import { layoutPhase } from '@/lib/branchLayout';
import { addStep, addStepToBranch, canMoveStep, moveStep, movePhase, removePhase, setPhase, type Draft } from '@/lib/draft';
import type { StepDef } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';
import { cn } from '@/lib/utils';
import { ConditionFields } from './ConditionFields';
import { DependencyArrows } from './DependencyArrows';
import { StepCard } from './StepCard';

/** Title and option label lookups over the whole draft (a condition may name an earlier phase's decision). */
export function decisionLookup(draft: Draft) {
  const byId = new Map<string, StepDef>(draft.phases.flatMap((p) => p.steps.map((s) => [s.id, s] as const)));
  return {
    decisionTitle: (id: string) => byId.get(id)?.title || id,
    optionLabel: (id: string, o: string) => byId.get(id)?.decision?.options.find((x) => x.id === o)?.label || o,
  };
}

export function PhaseColumn({ draft, pi, selectedId, errors, onChange, onSelect }: {
  draft: Draft;
  pi: number;
  selectedId: string | null;
  errors: GroupedErrors;
  onChange: (d: Draft) => void;
  onSelect: (stepId: string) => void;
}) {
  const uid = useId();
  const phase = draft.phases[pi]!;
  const [list, setList] = useState<HTMLDivElement | null>(null);
  const phaseErrors = errors.forPhase(pi);
  const layout = layoutPhase(draft.phases, pi);
  const lookup = decisionLookup(draft);
  const renderStep = (id: string) => {
    const si = phase.steps.findIndex((s) => s.id === id);
    const s = phase.steps[si]!;
    return (
      <StepCard
        key={s.id}
        step={s}
        condition={s.when ? `when ${lookup.decisionTitle(s.when.step)} = ${s.when.options.map((o) => lookup.optionLabel(s.when!.step, o)).join(', ')}` : null}
        selected={s.id === selectedId}
        errors={errors.forStep(pi, si)}
        canMoveUp={canMoveStep(draft, pi, si, -1)}
        canMoveDown={canMoveStep(draft, pi, si, 1)}
        onSelect={() => onSelect(s.id)}
        onMove={(delta) => onChange(moveStep(draft, pi, si, delta))}
      />
    );
  };
  return (
    <section aria-label={`Phase: ${phase.title}`} data-phase-id={phase.id} className={cn('flex shrink-0 flex-col gap-3 rounded-lg border bg-card p-3 text-card-foreground', phaseWidth(layout.units))}>
      <div className="grid gap-2">
        <Input aria-label="Phase title" value={phase.title} onChange={(e) => onChange(setPhase(draft, pi, { title: e.target.value }))} />
        <div className="flex items-center gap-1">
          <Input aria-label="Phase id" className="h-8 font-mono text-xs" value={phase.id} onChange={(e) => onChange(setPhase(draft, pi, { id: e.target.value }))} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Move phase left" disabled={pi === 0} onClick={() => onChange(movePhase(draft, pi, -1))}><ArrowLeftIcon /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Move phase right" disabled={pi === draft.phases.length - 1} onClick={() => onChange(movePhase(draft, pi, 1))}><ArrowRightIcon /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Delete phase" disabled={draft.phases.length === 1} onClick={() => onChange(removePhase(draft, pi))}><Trash2Icon /></Button>
        </div>
        <ConditionFields draft={draft} pi={pi} id={`${uid}-applies`} label="Applies" compact onChange={onChange} />
        {phaseErrors.map((m, i) => <p key={i} className="text-xs text-destructive">{m}</p>)}
      </div>
      <div ref={setList} className="relative flex flex-col gap-2 pr-8">
        <DependencyArrows container={list} steps={phase.steps} />
        <BlockList
          blocks={layout.blocks}
          r={{
            renderStep,
            decisionTitle: lookup.decisionTitle,
            optionLabel: lookup.optionLabel,
            showConflict: true,
            columnFooter: (decisionId, optionId) => (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full"
                title={`Add step to ${lookup.optionLabel(decisionId, optionId)}`}
                onClick={() => onChange(addStepToBranch(draft, pi, decisionId, optionId))}
              >
                <PlusIcon /><span className="min-w-0 truncate">Add step to {lookup.optionLabel(decisionId, optionId)}</span>
              </Button>
            ),
          }}
        />
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => onChange(addStep(draft, pi))}><PlusIcon />Add step</Button>
    </section>
  );
}
