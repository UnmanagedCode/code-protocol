import { PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { addPhase, type Draft } from '@/lib/draft';
import type { GroupedErrors } from '@/lib/validationErrors';
import { PhaseColumn } from './PhaseColumn';

/** Phases as columns, plus the add-phase button; `BoardLayout` supplies the scrolling row. */
export function PhaseBoard({ draft, selectedId, errors, onChange, onSelect }: {
  draft: Draft;
  selectedId: string | null;
  errors: GroupedErrors;
  onChange: (d: Draft) => void;
  onSelect: (stepId: string) => void;
}) {
  return (
    <>
      {draft.phases.map((p, pi) => (
        <PhaseColumn key={`${pi}`} draft={draft} pi={pi} selectedId={selectedId} errors={errors} onChange={onChange} onSelect={onSelect} />
      ))}
      <div className="w-72 shrink-0">
        <Button type="button" variant="outline" className="w-full" onClick={() => onChange(addPhase(draft))}><PlusIcon />Add phase</Button>
      </div>
    </>
  );
}
