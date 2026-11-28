import { Trash2Icon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { useResource } from '@/hooks/useResource';
import { setStep, type Draft } from '@/lib/draft';
import { endpoints } from '@/lib/endpoints';
import type { ProtocolSummary } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';
import { Field } from '@/components/Field';
import { ErrorNotice } from '@/components/ErrorNotice';

/**
 * The protocol a sub-protocol step starts a child run of (the protocol being edited is not offered), and the
 * values for the child's params: a literal, or `{{id}}` of one of this protocol's params.
 */
export function SubprotocolFields({ draft, pi, si, errors, selfId, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; selfId: string | null; onChange: (d: Draft) => void }) {
  const id = useId();
  const res = useResource<{ protocols: ProtocolSummary[] }>(endpoints.protocols);
  const step = draft.phases[pi]!.steps[si]!;
  const value = step.protocolId ?? '';
  const mapping = step.params ?? {};
  const all = res.data?.protocols ?? [];
  const others = all.filter((p) => p.id !== selfId);
  const declared = all.find((p) => p.id === value)?.params ?? [];
  const stale = Object.keys(mapping).filter((k) => !declared.some((d) => d.id === k));
  const setMapping = (next: Record<string, string>) => onChange(setStep(draft, pi, si, { params: next }));
  const paramErrors = errors.forField(pi, si, 'params');
  return (
    <>
      <Field label="Sub-protocol" htmlFor={`${id}-protocol`} errors={errors.forField(pi, si, 'protocolId')}>
        <NativeSelect className="w-full" id={`${id}-protocol`} value={value} onChange={(e) => onChange(setStep(draft, pi, si, { protocolId: e.target.value }))}>
          <option value="">— choose a protocol —</option>
          {value && !others.some((p) => p.id === value) && <option value={value}>{value}</option>}
          {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
        {res.error && <ErrorNotice error={res.error} />}
      </Field>
      {declared.map((d) => (
        <Field key={d.id} label={`${d.label} (${d.id})`} htmlFor={`${id}-param-${d.id}`} hint={`Pattern ${d.pattern}. A literal, or {{id}} of this protocol's param.`}>
          <Input id={`${id}-param-${d.id}`} className="font-mono text-xs" value={mapping[d.id] ?? ''} onChange={(e) => setMapping({ ...mapping, [d.id]: e.target.value })} />
        </Field>
      ))}
      {stale.map((k) => (
        <div key={k} className="flex items-center gap-2 text-sm">
          <span className="font-mono text-xs">{k}</span>
          <span className="text-muted-foreground">is not declared by the sub-protocol</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove mapping ${k}`} onClick={() => setMapping(Object.fromEntries(Object.entries(mapping).filter(([x]) => x !== k)))}><Trash2Icon /></Button>
        </div>
      ))}
      {paramErrors.map((m, i) => <p key={i} className="text-xs text-destructive">{m}</p>)}
    </>
  );
}
