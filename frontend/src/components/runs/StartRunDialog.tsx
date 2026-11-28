import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Dialog } from '@/components/ui/dialog';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Field } from '@/components/Field';
import { useResource } from '@/hooks/useResource';
import { ApiError, send } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { conductorLabel } from '@/lib/format';
import { navigate } from '@/lib/route';
import type { Conductor, ProtocolSummary, RunView } from '@/lib/types';

export function StartRunDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} title="Start run"><StartRunForm onClose={onClose} /></Dialog>;
}

function StartRunForm({ onClose }: { onClose: () => void }) {
  const uid = useId();
  const protocols = useResource<{ protocols: ProtocolSummary[] }>(endpoints.protocols);
  const conductors = useResource<{ conductors: Conductor[] }>(endpoints.conductors);
  const [protocolId, setProtocolId] = useState('');
  const [title, setTitle] = useState('');
  const [project, setProject] = useState('');
  const [worktree, setWorktree] = useState('');
  const [conductor, setConductor] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const declared = protocols.data?.protocols.find((p) => p.id === protocolId)?.params ?? [];
  // The server's refusal of one param shows at that field; the notice below it stays.
  const refusal = error instanceof ApiError && error.code === 'INVALID_ARGUMENT' ? (error.details as { param?: unknown } | undefined) : undefined;
  const refusedParam = typeof refusal?.param === 'string' ? refusal.param : null;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const body = {
        protocolId,
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(project.trim() ? { project: project.trim() } : {}),
        ...(worktree.trim() ? { worktree: worktree.trim() } : {}),
        ...(conductor ? { conductorSessionId: conductor } : {}),
        ...(declared.length > 0 ? { params: Object.fromEntries(declared.map((d) => [d.id, values[d.id] ?? ''])) } : {}),
      };
      const r = await send<{ run: RunView }>('POST', endpoints.runs(), body);
      onClose();
      navigate({ view: 'run', id: r.run.id });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Field label="Protocol" htmlFor={`${uid}-protocol`}>
        <NativeSelect className="w-full" id={`${uid}-protocol`} value={protocolId} onChange={(e) => { setProtocolId(e.target.value); setValues({}); }}>
          <option value="">— choose a protocol —</option>
          {(protocols.data?.protocols ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </NativeSelect>
      </Field>
      {declared.map((d) => (
        <Field key={d.id} label={`${d.label} (${d.id})`} htmlFor={`${uid}-param-${d.id}`} hint={`Pattern ${d.pattern}`} errors={refusedParam === d.id ? [(error as ApiError).message] : []}>
          <Input id={`${uid}-param-${d.id}`} value={values[d.id] ?? ''} onChange={(e) => setValues({ ...values, [d.id]: e.target.value })} />
        </Field>
      ))}
      <Field label="Title (optional)" htmlFor={`${uid}-title`}><Input id={`${uid}-title`} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Project (optional)" htmlFor={`${uid}-project`}><Input id={`${uid}-project`} value={project} onChange={(e) => setProject(e.target.value)} /></Field>
        <Field label="Worktree (optional)" htmlFor={`${uid}-worktree`}><Input id={`${uid}-worktree`} value={worktree} onChange={(e) => setWorktree(e.target.value)} /></Field>
      </div>
      <Field label="Conductor" htmlFor={`${uid}-conductor`}>
        <NativeSelect className="w-full" id={`${uid}-conductor`} value={conductor} onChange={(e) => setConductor(e.target.value)}>
          <option value="">none</option>
          {(conductors.data?.conductors ?? []).map((c) => <option key={c.sessionId} value={c.sessionId}>{conductorLabel(c)}</option>)}
        </NativeSelect>
      </Field>
      {conductors.error && <ErrorNotice error={conductors.error} />}
      {protocols.error && <ErrorNotice error={protocols.error} />}
      {error !== null && <ErrorNotice error={error} />}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || protocolId === ''}>Start run</Button>
      </div>
    </form>
  );
}
