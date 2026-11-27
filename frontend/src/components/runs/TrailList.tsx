import { Badge } from '@/components/ui/badge';
import { who, when } from '@/lib/format';
import type { CheckResult, SubmissionSummary, TrailEntry } from '@/lib/types';

function Summary({ label, s }: { label: string; s: SubmissionSummary }) {
  return (
    <div className="grid gap-0.5 text-xs">
      {s.option !== undefined && <p>option: <span className="font-mono">{s.option}</span></p>}
      <p>{label}: <span className="break-words whitespace-pre-wrap">{s.proofPreview}</span> <span className="text-muted-foreground">({s.proofChars} chars)</span></p>
      {s.artifacts.map((a, i) => (
        <p key={i} className="font-mono break-all text-muted-foreground">
          {a.kind === 'file' ? `${a.project ?? ''}${a.worktree ? `/${a.worktree}` : ''}${a.project ? ' : ' : ''}${a.path ?? ''}${a.lines ? ` L${a.lines.start}-${a.lines.end}` : ''}` : `content: ${a.label ?? ''} (${a.chars ?? 0} chars)`}
        </p>
      ))}
      {s.artifactCount > s.artifacts.length && <p className="text-muted-foreground">+{s.artifactCount - s.artifacts.length} more artifacts</p>}
      {s.check && <CheckLine check={s.check} />}
    </div>
  );
}
const CheckLine = ({ check }: { check: CheckResult }) => (
  <p>check {check.status}{check.exitCode !== null ? ` · exit ${check.exitCode}` : ''}{check.code ? ` · ${check.code}` : ''}</p>
);

/** The step's trail in stored (chronological) order. Every string is text. */
export function TrailList({ trail, dropped }: { trail: TrailEntry[]; dropped: number }) {
  return (
    <section aria-label="Trail" className="grid gap-2">
      <h4 className="text-sm font-semibold">Trail</h4>
      {dropped > 0 && <p className="rounded border border-warning/50 bg-warning/10 px-2 py-1 text-xs">{dropped} older {dropped === 1 ? 'entry was' : 'entries were'} dropped</p>}
      {trail.length === 0 && <p className="text-xs text-muted-foreground">No activity yet.</p>}
      <ol className="grid gap-2">
        {trail.map((t, i) => (
          <li key={i} className="grid gap-0.5 rounded-md border p-2 text-xs">
            <p className="flex flex-wrap items-center gap-1.5">
              <Badge variant="outline">{t.event}</Badge>
              {t.itemId && <span className="font-mono">item {t.itemId}</span>}
              <span className="text-muted-foreground">{when(t.at)} · {who(t.actor)}</span>
            </p>
            {t.reason && <p className="break-words whitespace-pre-wrap">reason: {t.reason}</p>}
            {t.verdict && <p>verdict: {t.verdict}</p>}
            {t.note && <p className="break-words whitespace-pre-wrap">note: {t.note}</p>}
            {t.cascadeFrom && <p>cascade from: <span className="font-mono">{t.cascadeFrom}</span></p>}
            {t.childRunId && <p>child run: <span className="font-mono">{t.childRunId}</span></p>}
            {t.command && <p className="font-mono break-words">{t.command}</p>}
            {t.submission && <Summary label="proof" s={t.submission} />}
            {t.signoff && <Summary label="sign-off" s={t.signoff} />}
            {t.check && <CheckLine check={t.check} />}
            {t.event === 'notify-failed' && (
              <p className="break-words">{t.text} · {t.attempts} attempts · {t.lastError}</p>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
