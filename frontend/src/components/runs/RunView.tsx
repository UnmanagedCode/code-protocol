import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ErrorNotice';
import { useLiveEvents } from '@/hooks/useLiveEvents';
import { useResource } from '@/hooks/useResource';
import { useState } from 'react';
import { endpoints } from '@/lib/endpoints';
import { target } from '@/lib/format';
import { go } from '@/lib/route';
import { runBadge } from '@/lib/statusStyle';
import type { RunView } from '@/lib/types';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { AssignConductor } from './AssignConductor';
import { PhaseProgress } from './PhaseProgress';
import { RunStepCard } from './RunStepCard';
import { StepPanel } from './StepPanel';

/** One run: its phases as columns of step cards, and the selected step's panel. */
export function RunDetail({ id, stepId }: { id: string; stepId?: string }) {
  const res = useResource<{ run: RunView }>(endpoints.run(id));
  const [deleted, setDeleted] = useState(false);
  const run = res.data?.run;

  // A change to this run, to its parent (which holds the assignment), or to a child run it started.
  useLiveEvents((e) => {
    if (e.type !== 'run') return;
    if (e.id === id) {
      if (e.deleted) setDeleted(true);
      else void res.reload();
      return;
    }
    if (e.id === run?.parent?.runId || run?.phases.some((p) => p.steps.some((s) => s.childRunId === e.id))) void res.reload();
  });

  if (deleted) return <Alert variant="warning"><AlertTitle>This run was deleted</AlertTitle></Alert>;
  if (!run) return res.error ? <ErrorNotice error={res.error} /> : <p className="text-sm text-muted-foreground">Loading…</p>;

  const statuses = new Map(run.phases.flatMap((p) => p.steps.map((s) => [s.id, s.status] as const)));
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={() => go({ view: 'runs', status: 'active' })}>← Runs</Button>
          <h2 className="text-lg font-semibold break-words">{run.title}</h2>
          <Badge variant={runBadge[run.status]}>{run.status}</Badge>
          {run.parent && <Button type="button" variant="outline" size="sm" onClick={() => go({ view: 'run', id: run.parent!.runId })}>Parent run <span className="font-mono">{run.parent.runId}</span></Button>}
        </div>
        <p className="text-sm text-muted-foreground">
          {run.protocolName} · {target(run.project, run.worktree)} · {run.progress.stepsDone}/{run.progress.steps} steps
        </p>
        <AssignConductor run={run} onChanged={res.reload} />
      </div>
      {res.error && <ErrorNotice error={res.error} />}
      <PhaseProgress phases={run.phases} />
      <div className="flex flex-col items-start gap-4 lg:flex-row">
        <div role="group" aria-label="Phases" className="flex w-full min-w-0 items-start gap-4 overflow-x-auto pb-2 lg:flex-1">
          {run.phases.map((p) => (
            <section key={p.id} aria-label={`Phase: ${p.title}`} data-phase-id={p.id} data-phase-status={p.status} className="flex w-72 shrink-0 flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground">
              <h3 className="text-sm font-semibold">{p.title}</h3>
              {p.steps.map((s) => (
                <RunStepCard
                  key={s.id}
                  step={s}
                  waitingOn={s.dependsOn.filter((d) => statuses.get(d) !== 'done')}
                  selected={s.id === stepId}
                  onSelect={() => go({ view: 'run', id, step: s.id })}
                />
              ))}
            </section>
          ))}
        </div>
        <aside aria-label="Step details" className="w-full min-w-0 shrink-0 rounded-lg lg:w-96 border bg-card p-4 text-card-foreground">
          {stepId ? <StepPanel key={stepId} run={run} stepId={stepId} onChanged={res.reload} /> : <p className="text-sm text-muted-foreground">Select a step to see its proof and actions.</p>}
        </aside>
      </div>
    </div>
  );
}
