import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ApiError } from '@/lib/api';
import { parseErrors } from '@/lib/validationErrors';

/** A refusal or failure, as text: the message, its code, and its details (never markup). */
export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  const e = error instanceof ApiError ? error : null;
  const message = error instanceof Error ? error.message : String(error);
  const validation = e?.code === 'DEFINITION_INVALID' ? parseErrors(e.details) : [];
  const usedBy = (e?.details as { usedBy?: unknown } | undefined)?.usedBy;
  const other = e?.details !== undefined && e.code !== 'DEFINITION_INVALID' && !Array.isArray(usedBy) ? JSON.stringify(e.details, null, 2) : null;
  return (
    <Alert variant="destructive">
      <AlertTitle>{e?.code ? `${message} (${e.code})` : message}</AlertTitle>
      <AlertDescription>
        {validation.length > 0 && (
          <ul className="list-disc pl-4">
            {validation.map((v, i) => <li key={i}>{v.path ? `${v.path}: ` : ''}{v.message}</li>)}
          </ul>
        )}
        {Array.isArray(usedBy) && <p>Used by: {usedBy.map(String).join(', ')}</p>}
        {other && <pre className="max-w-full whitespace-pre-wrap break-words">{other}</pre>}
      </AlertDescription>
    </Alert>
  );
}
