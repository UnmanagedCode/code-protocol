import { Badge } from '@/components/ui/badge';
import { bytes, target, when } from '@/lib/format';
import { checkBadge } from '@/lib/statusStyle';
import type { CheckResult } from '@/lib/types';

function Tail({ label, text, size, truncated }: { label: string; text: string | null; size: number; truncated: boolean }) {
  return (
    <div className="grid gap-1">
      <p className="text-xs text-muted-foreground">{label} · {bytes(size)}{truncated && ' · truncated'}</p>
      {text ? <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-words">{text}</pre> : <p className="text-xs text-muted-foreground">(no output kept)</p>}
    </div>
  );
}

export function CheckResultView({ check }: { check: CheckResult }) {
  return (
    <section aria-label="Check result" className="grid gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-semibold">Check</h4>
        <Badge variant={checkBadge[check.status]}>{check.status}</Badge>
        {check.exitCode !== null && <span className="text-xs">exit {check.exitCode}</span>}
        {check.code && <span className="text-xs">{check.code}</span>}
        {check.durationMs !== null && <span className="text-xs text-muted-foreground">{check.durationMs} ms</span>}
      </div>
      <pre className="rounded bg-muted p-2 text-xs whitespace-pre-wrap break-words">{check.command}</pre>
      <p className="text-xs text-muted-foreground">target {target(check.target.project, check.target.worktree)} · started {when(check.startedAt)}{check.finishedAt && ` · finished ${when(check.finishedAt)}`}</p>
      {check.error && <p className="text-xs text-destructive break-words">{check.error}</p>}
      {check.status !== 'running' && (
        <>
          <Tail label="stdout" text={check.stdoutTail} size={check.stdoutBytes} truncated={check.truncated.stdout} />
          <Tail label="stderr" text={check.stderrTail} size={check.stderrBytes} truncated={check.truncated.stderr} />
        </>
      )}
    </section>
  );
}
