import { Badge } from '@/components/ui/badge';
import { when } from '@/lib/format';
import type { ArtifactRecord } from '@/lib/types';

/** Artifacts as text only: a path is never a link, and snapshots and content are `<pre>`. */
export function ArtifactList({ artifacts }: { artifacts: ArtifactRecord[] }) {
  if (artifacts.length === 0) return null;
  return (
    <ul aria-label="Artifacts" className="grid gap-2">
      {artifacts.map((a, i) => (
        <li key={i} className="grid gap-1 rounded-md border p-2 text-xs">
          {a.kind === 'file' ? (
            <>
              <p className="font-mono break-all">
                {a.project ? `${a.project}${a.worktree ? `/${a.worktree}` : ''} : ` : ''}{a.path}
                {a.lines && <span className="ml-2 text-muted-foreground">L{a.lines.start}-{a.lines.end}</span>}
              </p>
              {a.snapshot ? (
                <>
                  <p className="text-muted-foreground">
                    snapshot captured {when(a.snapshot.capturedAt)}
                    {a.snapshot.truncated && <Badge variant="warning" className="ml-2">(truncated)</Badge>}
                  </p>
                  <pre className="max-h-64 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap break-words">{a.snapshot.text}</pre>
                </>
              ) : <p className="text-muted-foreground">no snapshot</p>}
            </>
          ) : (
            <>
              <p className="font-medium break-words">{a.label || 'content'}</p>
              <pre className="max-h-64 overflow-auto rounded bg-muted p-2 whitespace-pre-wrap break-words">{a.text}</pre>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
