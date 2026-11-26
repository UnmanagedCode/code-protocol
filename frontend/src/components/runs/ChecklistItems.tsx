import { Badge } from '@/components/ui/badge';
import type { StepView } from '@/lib/types';
import { LastClearedView, SubmissionView } from './SubmissionView';
import { ReopenForm } from './ReopenForm';

export function ChecklistItems({ runId, step, onChanged }: { runId: string; step: StepView; onChanged: () => Promise<unknown> }) {
  return (
    <section aria-label="Checklist items" className="grid gap-2">
      <h4 className="text-sm font-semibold">Items</h4>
      <ul className="grid gap-2">
        {(step.items ?? []).map((it) => (
          <li key={it.id} data-item-id={it.id} className="grid gap-2 rounded-md border p-3">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <span className="break-words">{it.text}</span>
              <Badge variant={it.status === 'accepted' ? 'success' : it.status === 'proof-submitted' ? 'info' : 'outline'}>{it.status}</Badge>
              <span className="font-mono text-xs text-muted-foreground">{it.id}</span>
            </p>
            {it.submission && <SubmissionView title={`Submission for ${it.id}`} submission={it.submission} />}
            {it.lastCleared && <LastClearedView title={`Last cleared for ${it.id}`} cleared={it.lastCleared} />}
            {it.status === 'accepted' && <ReopenForm runId={runId} stepId={step.id} itemId={it.id} onChanged={onChanged} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
