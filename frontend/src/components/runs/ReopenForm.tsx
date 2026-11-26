import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Field } from '@/components/Field';
import { send } from '@/lib/api';
import { endpoints } from '@/lib/endpoints';

/** Reopens a done step (or one accepted checklist item) with a required reason. */
export function ReopenForm({ runId, stepId, itemId, onChanged }: { runId: string; stepId: string; itemId?: string; onChanged: () => Promise<unknown> }) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const label = itemId ? 'Reopen item' : 'Reopen step';

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await send('POST', endpoints.runStep(runId, stepId, 'reopen'), itemId ? { reason, itemId } : { reason });
      setReason('');
      setOpen(false);
      await onChanged();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <div><Button type="button" variant="outline" size="sm" aria-label={itemId ? `${label} ${itemId}` : label} onClick={() => setOpen(true)}>{label}</Button></div>;
  return (
    <form className="grid gap-2 rounded-md border p-3" aria-label={itemId ? `${label} ${itemId}` : label} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Field label="Reason" htmlFor={`${uid}-reason`}>
        <Textarea id={`${uid}-reason`} required value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      {error !== null && <ErrorNotice error={error} />}
      <div className="flex gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={busy || reason.trim() === ''}>Confirm reopen</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => { setOpen(false); setError(null); }}>Cancel</Button>
      </div>
    </form>
  );
}
