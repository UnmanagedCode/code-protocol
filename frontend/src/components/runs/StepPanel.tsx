import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ErrorNotice';
import { send } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';
import { STEP_TYPE_INFO } from '@/lib/stepTypes';
import { stepBadge } from '@/lib/statusStyle';
import { go } from '@/lib/route';
import type { RunView } from '@/lib/types';
import { ChecklistItems } from './ChecklistItems';
import { CheckResultView } from './CheckResultView';
import { QuorumView } from './QuorumView';
import { ReopenForm } from './ReopenForm';
import { SignoffForm } from './SignoffForm';
import { LastClearedView, SubmissionView } from './SubmissionView';
import { TrailList } from './TrailList';

/** Everything about one step of a run, and the actions a human has on it. */
export function StepPanel({ run, stepId, onChanged }: { run: RunView; stepId: string; onChanged: () => Promise<unknown> }) {
  // The check being awaited: the startedAt of the result it replaces (null: none yet); undefined: not waiting.
  const [awaiting, setAwaiting] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const status = new Map(run.phases.flatMap((p) => p.steps.map((s) => [s.id, s.status] as const)));
  const step = run.phases.flatMap((p) => p.steps).find((s) => s.id === stepId);
  if (!step) return <p className="text-sm text-muted-foreground">This run has no step "{stepId}".</p>;
  const running = awaiting !== undefined || step.check?.status === 'running';
  // A skipped step never applies and a pending one waits on its decision: neither offers an action.
  const inactive = step.status === 'skipped' || step.status === 'pending';
  const options = step.decision?.options;

  async function runCheck() {
    setAwaiting(step!.check?.startedAt ?? null);
    setError(null);
    try {
      await send('POST', endpoints.runStep(run.id, stepId, 'check'));
      await onChanged();
    } catch (e) {
      setError(e);
      setAwaiting(undefined);
    }
  }
  // The result arrives through the event stream: a finished check newer than the one awaited ends "running".
  if (awaiting !== undefined && step.check && step.check.startedAt !== awaiting && step.check.status !== 'running') setAwaiting(undefined);

  return (
    <div className="grid gap-3" data-step-panel={step.id}>
      <div className="grid gap-1.5">
        <h3 className="text-base font-semibold break-words">{step.title}</h3>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="secondary">{STEP_TYPE_INFO[step.type].label}</Badge>
          <Badge variant={stepBadge[step.status]}>{step.status}</Badge>
          <span className="font-mono text-xs text-muted-foreground">{step.id}</span>
          {step.artifactsRequired && <Badge variant="outline">artifacts required</Badge>}
        </div>
        {step.dod && <p className="text-sm whitespace-pre-wrap break-words">{step.dod}</p>}
        {step.dependsOn.length > 0 && (
          <ul aria-label="Dependencies" className="text-xs text-muted-foreground">
            {step.dependsOn.map((d) => <li key={d}>depends on <span className="font-mono">{d}</span> — {status.get(d) === 'done' ? 'done' : (status.get(d) ?? 'unknown')}</li>)}
          </ul>
        )}
        {step.status === 'skipped' && step.condition && <p role="status" className="text-sm">not applicable: {step.condition.decisionTitle} chose {step.condition.optionLabel}</p>}
        {step.status === 'pending' && step.condition && <p role="status" className="text-sm">waiting on decision: {step.condition.decisionTitle}</p>}
      </div>

      {step.decision && (
        <section aria-label="Decision" className="grid gap-1.5 rounded-md border p-3">
          <h4 className="text-sm font-semibold">Decision</h4>
          <p className="text-sm whitespace-pre-wrap break-words">{step.decision.question}</p>
          <p className="text-xs text-muted-foreground">decided by {step.decision.decider === 'human' ? 'a human, in this page' : 'a worker, over MCP'}</p>
          <ul aria-label="Options" className="grid gap-1 text-sm">
            {step.decision.options.map((o) => (
              <li key={o.id} data-option-id={o.id} data-chosen={step.decision!.chosen === o.id ? 'true' : undefined} className="flex flex-wrap items-center gap-1.5">
                <span className="break-words">{o.label}</span>
                <span className="font-mono text-xs text-muted-foreground">{o.id}</span>
                {step.decision!.chosen === o.id && <Badge variant="success">chosen</Badge>}
              </li>
            ))}
          </ul>
          {step.status === 'done' && <p className="text-xs text-muted-foreground">Decisions are final.</p>}
        </section>
      )}

      {error !== null && <ErrorNotice error={error} />}

      {step.submission && <SubmissionView title="Pending submission" submission={step.submission} options={options} />}
      {step.signoff && <SubmissionView title="Sign-off" submission={step.signoff} options={options} />}
      {step.lastCleared && <LastClearedView cleared={step.lastCleared} options={options} />}

      {step.type === 'checklist' && <ChecklistItems runId={run.id} step={step} onChanged={onChanged} />}
      {step.type === 'quorum' && <QuorumView step={step} />}
      {step.type === 'command' && (
        <div className="grid gap-2">
          {step.check && <CheckResultView check={step.check} />}
          {running && <p role="status" className="text-sm font-medium">running</p>}
          {step.status !== 'done' && !inactive && <div><Button type="button" variant="outline" size="sm" disabled={running} onClick={() => void runCheck()}>Run check</Button></div>}
        </div>
      )}
      {step.type === 'subprotocol' && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {step.childRunId ? (
            <>
              <span>Child run <span className="font-mono">{step.childRunId}</span></span>
              <Button type="button" variant="outline" size="sm" onClick={() => go({ view: 'run', id: step.childRunId! })}>Open child run</Button>
            </>
          ) : <span className="text-muted-foreground">No child run started yet.</span>}
        </div>
      )}

      {step.type === 'human' && step.status !== 'done' && !inactive && <SignoffForm key={step.id} runId={run.id} stepId={step.id} artifactsRequired={step.artifactsRequired} onChanged={onChanged} />}
      {step.decision?.decider === 'human' && step.status !== 'done' && !inactive && (
        <SignoffForm key={step.id} runId={run.id} stepId={step.id} artifactsRequired={step.artifactsRequired} options={step.decision.options} onChanged={onChanged} />
      )}
      {step.status === 'done' && step.type !== 'subprotocol' && step.type !== 'decision' && <ReopenForm key={step.id} runId={run.id} stepId={step.id} onChanged={onChanged} />}

      {step.trail && <TrailList trail={step.trail} dropped={step.trailDropped ?? 0} />}
    </div>
  );
}
