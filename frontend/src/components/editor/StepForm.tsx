import { useEffect, useId, useState } from 'react';
import { Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/Field';
import { moveStepToPhase, removeStep, renameStepId, setStep, setStepType, toggleDependency, type Draft } from '@/lib/draft';
import { STEP_TYPE_INFO, STEP_TYPES } from '@/lib/stepTypes';
import type { StepType } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';
import { ConditionFields } from './ConditionFields';
import { ChecklistFields } from './typeFields/ChecklistFields';
import { CommandFields } from './typeFields/CommandFields';
import { DecisionFields } from './typeFields/DecisionFields';
import { QuorumFields } from './typeFields/QuorumFields';
import { SubprotocolFields } from './typeFields/SubprotocolFields';

// The step paths the form shows beside a field; any other error on the step is listed at the top.
const FIELD_PATHS = ['id', 'title', 'dod', 'type', 'dependsOn', 'artifactsRequired', 'items', 'command', 'quorum', 'protocolId', 'decision', 'when', 'params'];

export function StepForm({ draft, pi, si, errors, selfId, onChange }: {
  draft: Draft;
  pi: number;
  si: number;
  errors: GroupedErrors;
  selfId: string | null;
  /** `selectId` follows a step whose id the change renamed. */
  onChange: (d: Draft, selectId?: string) => void;
}) {
  const uid = useId();
  const phase = draft.phases[pi]!;
  const step = phase.steps[si]!;
  const info = STEP_TYPE_INFO[step.type];
  const f = (name: string) => errors.forField(pi, si, name);
  const other = errors.forStepExcept(pi, si, FIELD_PATHS);
  const others = phase.steps.filter((s) => s.id !== step.id);
  // The id field keeps what is typed; a blank or taken id is not committed, and the field snaps back on blur.
  const [idText, setIdText] = useState(step.id);
  useEffect(() => setIdText(step.id), [step.id]);
  return (
    <form className="grid gap-4" aria-label={`Step: ${step.title}`} onSubmit={(e) => e.preventDefault()}>
      {other.length > 0 && <ul className="list-disc pl-4 text-xs text-destructive">{other.map((m, i) => <li key={i}>{m}</li>)}</ul>}
      <Field label="Title" htmlFor={`${uid}-title`} errors={f('title')}>
        <Input id={`${uid}-title`} value={step.title} onChange={(e) => onChange(setStep(draft, pi, si, { title: e.target.value }))} />
      </Field>
      <Field label="Step id" htmlFor={`${uid}-id`} errors={f('id')} hint="Renaming updates every dependency on this step.">
        <Input id={`${uid}-id`} className="font-mono text-xs" value={idText} onBlur={() => setIdText(step.id)} onChange={(e) => { setIdText(e.target.value); const next = renameStepId(draft, pi, si, e.target.value); if (next !== draft) onChange(next, next.phases[pi]!.steps[si]!.id); }} />
      </Field>
      <Field label="Definition of done" htmlFor={`${uid}-dod`} errors={f('dod')}>
        <Textarea id={`${uid}-dod`} value={step.dod} onChange={(e) => onChange(setStep(draft, pi, si, { dod: e.target.value }))} />
      </Field>
      <Field label="Type" htmlFor={`${uid}-type`} errors={f('type')}>
        <NativeSelect className="w-full" id={`${uid}-type`} value={step.type} onChange={(e) => onChange(setStepType(draft, pi, si, e.target.value as StepType))}>
          {STEP_TYPES.map((t) => <option key={t} value={t}>{STEP_TYPE_INFO[t].label}</option>)}
        </NativeSelect>
      </Field>
      {info.allowsArtifactsRequired && (
        <Field label="Artifacts" errors={f('artifactsRequired')}>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={step.artifactsRequired} onChange={(e) => onChange(setStep(draft, pi, si, { artifactsRequired: e.target.checked }))} />
            Proof must include artifacts
          </label>
        </Field>
      )}
      {step.type === 'checklist' && <ChecklistFields draft={draft} pi={pi} si={si} errors={errors} onChange={onChange} />}
      {step.type === 'command' && <CommandFields draft={draft} pi={pi} si={si} errors={errors} onChange={onChange} />}
      {step.type === 'quorum' && <QuorumFields draft={draft} pi={pi} si={si} errors={errors} onChange={onChange} />}
      {step.type === 'subprotocol' && <SubprotocolFields draft={draft} pi={pi} si={si} errors={errors} selfId={selfId} onChange={onChange} />}
      {step.type === 'decision' && <DecisionFields draft={draft} pi={pi} si={si} errors={errors} onChange={onChange} />}
      <ConditionFields draft={draft} pi={pi} si={si} id={`${uid}-condition`} label="Condition" errors={f('when')} onChange={onChange} />
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-sm font-medium">Depends on</legend>
        {others.length === 0 && <p className="text-xs text-muted-foreground">No other step in this phase.</p>}
        {others.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-primary" checked={step.dependsOn.includes(s.id)} onChange={() => onChange(toggleDependency(draft, pi, si, s.id))} />
            <span className="break-words">{s.title || s.id}</span>
            <span className="font-mono text-xs text-muted-foreground">{s.id}</span>
          </label>
        ))}
        {f('dependsOn').map((m, i) => <p key={i} className="text-xs text-destructive">{m}</p>)}
      </fieldset>
      {draft.phases.length > 1 && (
        <Field label="Phase" htmlFor={`${uid}-phase`} hint="Moving a step clears its dependencies; dependencies stay inside one phase.">
          <NativeSelect className="w-full" id={`${uid}-phase`} value={String(pi)} onChange={(e) => onChange(moveStepToPhase(draft, pi, si, Number(e.target.value)))}>
            {draft.phases.map((p, k) => <option key={k} value={k}>{p.title}</option>)}
          </NativeSelect>
        </Field>
      )}
      <Button type="button" variant="outline" disabled={phase.steps.length === 1} onClick={() => onChange(removeStep(draft, pi, si))}><Trash2Icon />Delete step</Button>
    </form>
  );
}
