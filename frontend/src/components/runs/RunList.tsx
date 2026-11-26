import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { ErrorNotice } from '@/components/ErrorNotice';
import { useLiveEvents } from '@/hooks/useLiveEvents';
import { useResource } from '@/hooks/useResource';
import { endpoints, type RunStatusFilter } from '@/lib/endpoints';
import { target, when } from '@/lib/format';
import { go } from '@/lib/route';
import { runBadge } from '@/lib/statusStyle';
import type { RunBrief } from '@/lib/types';
import { StartRunDialog } from './StartRunDialog';

export function RunList({ status }: { status: RunStatusFilter }) {
  const res = useResource<{ runs: RunBrief[] }>(endpoints.runs(status));
  const [starting, setStarting] = useState(false);
  useLiveEvents((e) => { if (e.type === 'run') void res.reload(); });
  const runs = res.data?.runs;
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Runs</h2>
        <div className="flex items-center gap-2">
          <label htmlFor="run-status" className="text-sm text-muted-foreground">Show</label>
          <NativeSelect id="run-status" size="sm" value={status} onChange={(e) => go({ view: 'runs', status: e.target.value as RunStatusFilter })}>
            <option value="active">active</option>
            <option value="done">done</option>
            <option value="all">all</option>
          </NativeSelect>
          <Button type="button" onClick={() => setStarting(true)}>Start run</Button>
        </div>
      </div>
      {res.error && <ErrorNotice error={res.error} />}
      {runs && runs.length === 0 && <p className="text-sm text-muted-foreground">No runs.</p>}
      <ul className="grid gap-2">
        {runs?.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              data-run-id={r.id}
              onClick={() => go({ view: 'run', id: r.id })}
              className="grid w-full gap-1 rounded-lg border bg-card p-3 text-left text-card-foreground hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="line-clamp-2 font-medium">{r.title}</span>
                <Badge variant={runBadge[r.status]}>{r.status}</Badge>
                {r.parent && <Badge variant="outline">sub-run</Badge>}
              </span>
              <span className="line-clamp-1 text-sm text-muted-foreground">{r.protocolName}</span>
              <span className="text-xs text-muted-foreground">
                {r.progress.stepsDone}/{r.progress.steps} steps · {r.progress.phasesComplete}/{r.progress.phases} phases · {r.conductorSessionId ?? 'unassigned'} · {target(r.project, r.worktree)} · {when(r.createdAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <StartRunDialog open={starting} onClose={() => setStarting(false)} />
    </div>
  );
}
