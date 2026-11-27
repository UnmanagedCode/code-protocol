import { who, when } from '@/lib/format';
import type { DecisionOption, LastCleared, Submission } from '@/lib/types';
import { ArtifactList } from './ArtifactList';

/** One full submission: a decision's choice, its proof, who submitted and accepted it, and its artifacts. */
export function SubmissionView({ title, submission, cleared, options }: { title: string; submission: Submission; cleared?: Pick<LastCleared, 'event' | 'at' | 'by'>; options?: DecisionOption[] }) {
  return (
    <section aria-label={title} className="grid gap-2 rounded-md border p-3">
      <h4 className="text-sm font-semibold">{title}</h4>
      {cleared && <p className="text-xs font-medium">{cleared.event} at {when(cleared.at)} by {who(cleared.by)}</p>}
      {submission.option !== undefined && (
        <p className="text-sm">Choice: <span className="font-medium">{options?.find((o) => o.id === submission.option)?.label ?? submission.option}</span> <span className="font-mono text-xs text-muted-foreground">({submission.option})</span></p>
      )}
      <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-words">{submission.proof}</pre>
      <p className="text-xs text-muted-foreground">
        submitted by {who(submission.submittedBy)} at {when(submission.submittedAt)}
        {submission.acceptedBy && <> · accepted by {who(submission.acceptedBy)} at {when(submission.acceptedAt)}</>}
      </p>
      <ArtifactList artifacts={submission.artifacts} />
    </section>
  );
}

export function LastClearedView({ cleared, title = 'Last cleared', options }: { cleared: LastCleared; title?: string; options?: DecisionOption[] }) {
  return <SubmissionView title={title} submission={cleared.submission} cleared={cleared} options={options} />;
}
