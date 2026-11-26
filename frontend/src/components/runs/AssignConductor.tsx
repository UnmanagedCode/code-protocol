import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { ErrorNotice } from '@/components/ErrorNotice';
import { useResource } from '@/hooks/useResource';
import { send } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { conductorLabel } from '@/lib/format';
import type { Conductor, RunBrief } from '@/lib/types';

/** Shows the run tree's conductor and assigns another live `.conduct` session, or none. */
export function AssignConductor({ run, onChanged }: { run: RunBrief; onChanged: () => Promise<unknown> }) {
  const uid = useId();
  const list = useResource<{ conductors: Conductor[] }>(endpoints.conductors);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const current = run.conductorSessionId;
  const conductors = list.data?.conductors ?? [];
  const live = current !== null && conductors.some((c) => c.sessionId === current);

  async function assign(conductorSessionId: string | null) {
    setBusy(true);
    setError(null);
    try {
      await send('PATCH', endpoints.run(run.id), { conductorSessionId });
      await onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Conductor:</span>
        <span className="font-mono">{current === null ? 'unassigned' : live ? current : `${current} (not live)`}</span>
        <label htmlFor={`${uid}-assign`} className="sr-only">Assign conductor</label>
        <NativeSelect id={`${uid}-assign`} size="sm" value="" disabled={busy} onChange={(e) => { if (e.target.value) void assign(e.target.value); }}>
          <option value="">Assign…</option>
          {conductors.map((c) => <option key={c.sessionId} value={c.sessionId}>{conductorLabel(c)}</option>)}
        </NativeSelect>
        <Button type="button" variant="outline" size="sm" disabled={busy || current === null} onClick={() => void assign(null)}>Unassign</Button>
      </div>
      {run.parent && <p className="text-xs text-muted-foreground">This is a child run: assignment applies to the whole run tree.</p>}
      {list.error && <ErrorNotice error={list.error} />}
      {error !== null && <ErrorNotice error={error} />}
    </div>
  );
}
