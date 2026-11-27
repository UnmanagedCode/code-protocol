import { Field } from '@/components/Field';
import { NativeSelect } from '@/components/ui/native-select';
import {
  decisionsBefore, setPhaseCondition, setStepCondition, togglePhaseConditionOption, toggleStepConditionOption, type Draft,
} from '@/lib/draft';
import type { Condition } from '@/lib/types';

/**
 * The condition of a phase (no `si`) or a step: "Always", or a decision that comes before it, and the options of that
 * decision it applies on. A current condition naming a decision that does not come first is kept and shown, disabled,
 * so the author sees it next to the server's error.
 */
export function ConditionFields({ draft, pi, si, id, label, errors = [], compact = false, onChange }: {
  draft: Draft;
  pi: number;
  si?: number;
  id: string;
  label: string;
  errors?: string[];
  /** The phase header: shown only when there is something to choose or a condition is set. */
  compact?: boolean;
  onChange: (d: Draft) => void;
}) {
  const holder = si === undefined ? draft.phases[pi]! : draft.phases[pi]!.steps[si]!;
  const when = holder.when;
  const choices = decisionsBefore(draft, pi, si);
  if (compact && choices.length === 0 && !when) return null;
  const current = when ? draft.phases.flatMap((p) => p.steps).find((s) => s.id === when.step) : undefined;
  const set = (w: Condition | null) => onChange(si === undefined ? setPhaseCondition(draft, pi, w) : setStepCondition(draft, pi, si, w));
  const toggle = (o: string) => onChange(si === undefined ? togglePhaseConditionOption(draft, pi, o) : toggleStepConditionOption(draft, pi, si, o));
  const pick = (v: string) => {
    const dec = choices.find((c) => c.id === v);
    set(dec?.decision ? { step: dec.id, options: [dec.decision.options[0]!.id] } : null);
  };
  return (
    <div className="grid gap-1.5">
      <Field label={label} htmlFor={id} errors={errors}>
        <NativeSelect className="w-full" size={compact ? 'sm' : 'default'} id={id} value={when?.step ?? ''} onChange={(e) => pick(e.target.value)}>
          <option value="">Always</option>
          {choices.map((c) => <option key={c.id} value={c.id}>when {c.title || c.id}</option>)}
          {when && !choices.some((c) => c.id === when.step) && <option value={when.step} disabled>when {current?.title || when.step} (must come before)</option>}
        </NativeSelect>
      </Field>
      {when && current?.decision && (
        <fieldset className="grid gap-1">
          <legend className="mb-1 text-xs text-muted-foreground">Applies when the decision picks</legend>
          {current.decision.options.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={when.options.includes(o.id)} onChange={() => toggle(o.id)} />
              <span className="break-words">{o.label || o.id}</span>
              <span className="font-mono text-xs text-muted-foreground">{o.id}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
