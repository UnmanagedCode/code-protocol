import { useId } from 'react';
import { NativeSelect } from '@/components/ui/native-select';
import { useResource } from '@/hooks/useResource';
import { setStep, type Draft } from '@/lib/draft';
import { endpoints } from '@/lib/endpoints';
import type { ProtocolSummary } from '@/lib/types';
import type { GroupedErrors } from '@/lib/validationErrors';
import { Field } from '@/components/Field';
import { ErrorNotice } from '@/components/ErrorNotice';

/** The protocol a sub-protocol step starts a child run of; the protocol being edited is not offered. */
export function SubprotocolFields({ draft, pi, si, errors, selfId, onChange }: { draft: Draft; pi: number; si: number; errors: GroupedErrors; selfId: string | null; onChange: (d: Draft) => void }) {
  const id = useId();
  const res = useResource<{ protocols: ProtocolSummary[] }>(endpoints.protocols);
  const value = draft.phases[pi]!.steps[si]!.protocolId ?? '';
  const others = (res.data?.protocols ?? []).filter((p) => p.id !== selfId);
  return (
    <Field label="Sub-protocol" htmlFor={`${id}-protocol`} errors={errors.forField(pi, si, 'protocolId')}>
      <NativeSelect className="w-full" id={`${id}-protocol`} value={value} onChange={(e) => onChange(setStep(draft, pi, si, { protocolId: e.target.value }))}>
        <option value="">— choose a protocol —</option>
        {value && !others.some((p) => p.id === value) && <option value={value}>{value}</option>}
        {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </NativeSelect>
      {res.error && <ErrorNotice error={res.error} />}
    </Field>
  );
}
