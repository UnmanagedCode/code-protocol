import { useId, useState } from 'react';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Field } from '@/components/Field';
import { send } from '@/lib/api';
import { blankRow, toArtifactInput, type ArtifactRow } from '@/lib/artifactsInput';
import { endpoints } from '@/lib/endpoints';
import type { DecisionOption } from '@/lib/types';

/**
 * A human step's sign-off: proof (required) and optional file or content artifacts. With `options` it records a
 * human-decided decision instead: a required choice, and the proof is the "why".
 */
export function SignoffForm({ runId, stepId, artifactsRequired, options, onChanged }: { runId: string; stepId: string; artifactsRequired: boolean; options?: DecisionOption[]; onChanged: () => Promise<unknown> }) {
  const uid = useId();
  const [proof, setProof] = useState('');
  const [option, setOption] = useState('');
  const title = options ? 'Record decision' : 'Sign off';
  const [rows, setRows] = useState<ArtifactRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const setRow = (i: number, patch: Partial<ArtifactRow>) => setRows(rows.map((r, k) => (k === i ? ({ ...r, ...patch } as ArtifactRow) : r)));

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await send('POST', endpoints.runStep(runId, stepId, 'signoff'), { proof, ...(options ? { option } : {}), ...(rows.length > 0 ? { artifacts: toArtifactInput(rows) } : {}) });
      setProof('');
      setOption('');
      setRows([]);
      await onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-3 rounded-md border p-3" aria-label={title} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <h4 className="text-sm font-semibold">{title}</h4>
      {options && (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-sm font-medium">Choice</legend>
          {options.map((o) => (
            <label key={o.id} className="flex items-center gap-2 text-sm">
              <input type="radio" required name={`${uid}-option`} className="size-4 accent-primary" value={o.id} checked={option === o.id} onChange={() => setOption(o.id)} />
              <span className="break-words">{o.label}</span>
              <span className="font-mono text-xs text-muted-foreground">{o.id}</span>
            </label>
          ))}
        </fieldset>
      )}
      <Field label={options ? 'Why' : 'Proof'} htmlFor={`${uid}-proof`}>
        <Textarea id={`${uid}-proof`} required value={proof} onChange={(e) => setProof(e.target.value)} />
      </Field>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Artifacts{artifactsRequired && <span className="ml-2 text-xs font-normal">artifacts required</span>}</legend>
        {rows.map((r, i) => (
          <div key={i} className="grid gap-1.5 rounded-md border p-2">
            {r.kind === 'file' ? (
              <>
                <Input aria-label={`Artifact ${i + 1} path`} placeholder="path/in/project" value={r.path} onChange={(e) => setRow(i, { path: e.target.value })} />
                <div className="grid grid-cols-3 gap-1.5">
                  <Input aria-label={`Artifact ${i + 1} lines`} placeholder="lines 3-9" value={r.lines} onChange={(e) => setRow(i, { lines: e.target.value })} />
                  <Input aria-label={`Artifact ${i + 1} project`} placeholder="project" value={r.project} onChange={(e) => setRow(i, { project: e.target.value })} />
                  <Input aria-label={`Artifact ${i + 1} worktree`} placeholder="worktree" value={r.worktree} onChange={(e) => setRow(i, { worktree: e.target.value })} />
                </div>
              </>
            ) : (
              <>
                <Input aria-label={`Artifact ${i + 1} label`} placeholder="label" value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} />
                <Textarea aria-label={`Artifact ${i + 1} content`} value={r.content} onChange={(e) => setRow(i, { content: e.target.value })} />
              </>
            )}
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove artifact ${i + 1}`} onClick={() => setRows(rows.filter((_, k) => k !== i))}><Trash2Icon />Remove</Button>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => setRows([...rows, blankRow('file')])}><PlusIcon />File artifact</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setRows([...rows, blankRow('content')])}><PlusIcon />Content artifact</Button>
        </div>
      </fieldset>
      {error !== null && <ErrorNotice error={error} />}
      <Button type="submit" disabled={busy || proof.trim() === '' || (options !== undefined && option === '')}>{title}</Button>
    </form>
  );
}
