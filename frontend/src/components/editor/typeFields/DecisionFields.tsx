import { useEffect, useId, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/Field';
import { MAX_COLUMNS } from '@/components/branch/layoutClasses';
import { addOption, moveOption, removeOption, setOption, setStep, type Draft } from '@/lib/draft';
import { DECIDER_LABELS } from '@/lib/stepTypes';
import type { Decider } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';

/** A decision's question, who decides it, and its options (2 to MAX_COLUMNS). */
export function DecisionFields({ draft, pi, si, errors, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; onChange: (d: Draft) => void }) {
  const id = useId();
  const dec = draft.phases[pi]!.steps[si]!.decision!;
  const set = (patch: Partial<typeof dec>) => onChange(setStep(draft, pi, si, { decision: { ...dec, ...patch } }));
  const f = (name: string) => errors.forField(pi, si, `decision.${name}`);
  return (
    <div className="grid gap-4">
      <Field label="Question" htmlFor={`${id}-question`} errors={f('question')}>
        <Textarea id={`${id}-question`} value={dec.question} onChange={(e) => set({ question: e.target.value })} />
      </Field>
      <Field label="Decided by" htmlFor={`${id}-decider`} errors={f('decider')}>
        <NativeSelect className="w-full" id={`${id}-decider`} value={dec.decider} onChange={(e) => set({ decider: e.target.value as Decider })}>
          {(Object.keys(DECIDER_LABELS) as Decider[]).map((d) => <option key={d} value={d}>{DECIDER_LABELS[d]}</option>)}
        </NativeSelect>
      </Field>
      <Field label="Options" errors={f('options')}>
        <ul className="grid gap-2">
          {dec.options.map((o, oi) => (
            <li key={oi} className="grid gap-1 rounded-md border p-2">
              <Input aria-label={`Option ${oi + 1} label`} value={o.label} onChange={(e) => onChange(setOption(draft, pi, si, oi, { label: e.target.value }))} />
              <div className="flex items-center gap-1">
                <OptionId value={o.id} label={`Option ${oi + 1} id`} onCommit={(next) => onChange(setOption(draft, pi, si, oi, { id: next }))} />
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move option ${oi + 1} up`} disabled={oi === 0} onClick={() => onChange(moveOption(draft, pi, si, oi, -1))}><ArrowUpIcon /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move option ${oi + 1} down`} disabled={oi === dec.options.length - 1} onClick={() => onChange(moveOption(draft, pi, si, oi, 1))}><ArrowDownIcon /></Button>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove option ${oi + 1}`} disabled={dec.options.length <= 2} onClick={() => onChange(removeOption(draft, pi, si, oi))}><Trash2Icon /></Button>
              </div>
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" disabled={dec.options.length >= MAX_COLUMNS} onClick={() => onChange(addOption(draft, pi, si))}><PlusIcon />Add option</Button>
      </Field>
    </div>
  );
}

/** An option id field: keeps what is typed; a blank or taken id is not committed and the field snaps back on blur. */
function OptionId({ value, label, onCommit }: { value: string; label: string; onCommit: (next: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <Input aria-label={label} className="h-8 font-mono text-xs" value={text} onBlur={() => setText(value)} onChange={(e) => { setText(e.target.value); onCommit(e.target.value); }} />;
}
