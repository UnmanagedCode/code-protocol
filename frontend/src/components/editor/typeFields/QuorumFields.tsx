import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { setStep, type Draft } from '@/lib/draft';
import type { GroupedErrors } from '@/lib/validationErrors';
import { Field } from '@/components/Field';

export function QuorumFields({ draft, pi, si, errors, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; onChange: (d: Draft) => void }) {
  const id = useId();
  const q = draft.phases[pi]!.steps[si]!.quorum!;
  const set = (patch: Partial<typeof q>) => onChange(setStep(draft, pi, si, { quorum: { ...q, ...patch } }));
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label="Approvals required" htmlFor={`${id}-req`} errors={errors.forField(pi, si, 'quorum')}>
        <Input id={`${id}-req`} type="number" min={1} value={q.required} onChange={(e) => set({ required: Number(e.target.value) })} />
      </Field>
      <Field label="Attesters (of)" htmlFor={`${id}-of`}>
        <Input id={`${id}-of`} type="number" min={1} value={q.of} onChange={(e) => set({ of: Number(e.target.value) })} />
      </Field>
    </div>
  );
}
