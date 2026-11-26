import { who, when } from '@/lib/format';
import type { LastCleared, Submission } from '@/lib/types';
import { ArtifactList } from './ArtifactList';

/** One full submission: its proof, who submitted and accepted it, and its artifacts. */
export function SubmissionView({ title, submission, cleared }: { title: string; submission: Submission; cleared?: Pick<LastCleared, 'event' | 'at' | 'by'> }) {
  return (
    <section aria-label={title} className="grid gap-2 rounded-md border p-3">
      <h4 className="text-sm font-semibold">{title}</h4>
      {cleared && <p className="text-xs text-warning">{cleared.event} at {when(cleared.at)} by {who(cleared.by)}</p>}
      <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-words">{submission.proof}</pre>
      <p className="text-xs text-muted-foreground">
        submitted by {who(submission.submittedBy)} at {when(submission.submittedAt)}
        {submission.acceptedBy && <> · accepted by {who(submission.acceptedBy)} at {when(submission.acceptedAt)}</>}
      </p>
      <ArtifactList artifacts={submission.artifacts} />
    </section>
  );
}

export function LastClearedView({ cleared, title = 'Last cleared' }: { cleared: LastCleared; title?: string }) {
  return <SubmissionView title={title} submission={cleared.submission} cleared={cleared} />;
}
