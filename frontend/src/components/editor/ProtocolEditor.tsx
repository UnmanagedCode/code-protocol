import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Field } from '@/components/Field';
import { useLiveEvents } from '@/hooks/useLiveEvents';
import { useResource } from '@/hooks/useResource';
import { ApiError, send } from '@/lib/api';
import { fromProtocol, newDraft, toBody, type Draft } from '@/lib/draft';
import { endpoints } from '@/lib/endpoints';
import { go, navigate, setLeaveGuard, type Route } from '@/lib/route';
import type { Protocol } from '@/lib/types';
import { groupErrors, parseErrors, type GroupedErrors } from '@/lib/validationErrors';
import { PhaseBoard } from './PhaseBoard';
import { StepForm } from './StepForm';

const NO_ERRORS = groupErrors([]);

interface Baseline { draft: Draft; revision: number | null }
const NEW: Baseline = { draft: newDraft(), revision: null };
const same = (a: Draft, b: Draft) => JSON.stringify(toBody(a)) === JSON.stringify(toBody(b));

/**
 * The definition editor. `draft` is the user's working copy; `baseline` is the server copy it was loaded
 * from (and its revision). A reload replaces the draft only when it is clean. A save moves the baseline to
 * the saved copy and keeps any edit made while it was in flight; "discard" is an explicit adoption.
 */
export function ProtocolEditor({ id }: { id: string }) {
  const isNew = id === 'new';
  const res = useResource<{ protocol: Protocol }>(isNew ? null : endpoints.protocol(id));
  const [baseline, setBaseline] = useState<Baseline | null>(isNew ? NEW : null);
  const [draft, setDraft] = useState<Draft>(() => (isNew ? NEW.draft : newDraft()));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState<number | null>(null);
  const [errors, setErrors] = useState<GroupedErrors>(NO_ERRORS);
  const [deleted, setDeleted] = useState(false);
  const [confirm, setConfirm] = useState<'reload' | 'delete' | null>(null);
  const [leaveTo, setLeaveTo] = useState<Route | null>(null);
  // Bumped by every user edit: a save that finds it unchanged knows the draft is what it sent.
  const generation = useRef(0);

  const dirty = baseline !== null && !same(draft, baseline.draft);
  const serverRevision = res.data?.protocol.revision;

  const take = (p: Protocol) => {
    const next = fromProtocol(p);
    setBaseline({ draft: next, revision: p.revision });
    setDraft(next);
  };

  // Take the fetched copy: the first load, or any reload while the draft is clean.
  useEffect(() => {
    const p = res.data?.protocol;
    if (!p) return;
    if (baseline !== null && dirty) return;
    take(p);
    // Only a new fetched copy triggers this; `dirty` and `baseline` are read as of that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [res.data]);

  useLiveEvents((e) => {
    if (e.type !== 'protocol' || e.id !== id) return;
    if (e.deleted) setDeleted(true);
    else void res.reload();
  });

  useEffect(() => {
    if (!dirty) return;
    setLeaveGuard((to) => { setLeaveTo(to); return true; });
    return () => setLeaveGuard(null);
  }, [dirty]);

  const where = useMemo(() => {
    for (let pi = 0; pi < draft.phases.length; pi++) {
      const si = draft.phases[pi]!.steps.findIndex((s) => s.id === selectedId);
      if (si >= 0) return { pi, si };
    }
    return null;
  }, [draft, selectedId]);

  function update(next: Draft, selectId?: string) {
    generation.current++;
    setDraft(next);
    if (selectId !== undefined) setSelectedId(selectId);
    setErrors(NO_ERRORS);
  }

  async function save(revision?: number) {
    setSaving(true);
    setError(null);
    setConflict(null);
    setErrors(NO_ERRORS);
    try {
      if (isNew) {
        const r = await send<{ protocol: Protocol }>('POST', endpoints.protocols, toBody(draft));
        navigate({ view: 'protocol', id: r.protocol.id });
        return;
      }
      const sentAt = generation.current;
      const r = await send<{ protocol: Protocol }>('PUT', endpoints.protocol(id), { revision: revision ?? baseline!.revision, ...toBody(draft) });
      // The saved copy is the new baseline. Edits made while the request was in flight stay in the draft.
      if (generation.current === sentAt) take(r.protocol);
      else setBaseline({ draft: fromProtocol(r.protocol), revision: r.protocol.revision });
      await res.reload();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') setConflict((e.details as { revision: number }).revision);
      else if (e instanceof ApiError && e.code === 'DEFINITION_INVALID') { setErrors(groupErrors(parseErrors(e.details))); setError(null); }
      else setError(e);
    } finally {
      setSaving(false);
    }
  }

  async function discardAndReload() {
    setConfirm(null);
    // A concurrent reload supersedes this one (and resolves undefined): ask once more so the discard lands.
    const fresh = (await res.reload()) ?? (await res.reload());
    if (fresh) {
      take(fresh.protocol);
      setConflict(null);
    }
  }

  async function remove() {
    setConfirm(null);
    try {
      await send('DELETE', endpoints.protocol(id));
      setLeaveGuard(null);
      navigate({ view: 'protocols' });
    } catch (e) {
      setError(e);
    }
  }

  if (!isNew && !baseline) {
    return res.error ? <ErrorNotice error={res.error} /> : <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  const behind = !isNew && dirty && !saving && serverRevision !== undefined && baseline!.revision !== null && serverRevision > baseline!.revision;
  const selfId = isNew ? null : id;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Button type="button" variant="ghost" size="sm" onClick={() => go({ view: 'protocols' })}>← Protocols</Button>
        <Field label="Name" htmlFor="protocol-name" className="min-w-56 flex-1">
          <Input id="protocol-name" value={draft.name} onChange={(e) => update({ ...draft, name: e.target.value })} />
        </Field>
        <Field label="Description" htmlFor="protocol-description" className="min-w-56 flex-[2]">
          <Input id="protocol-description" value={draft.description} onChange={(e) => update({ ...draft, description: e.target.value })} />
        </Field>
        {baseline!.revision !== null && <span className="shrink-0 pb-2 text-sm whitespace-nowrap text-muted-foreground">rev {baseline!.revision}</span>}
        <Button type="button" disabled={saving || deleted || (!isNew && !dirty)} onClick={() => void save()}>Save</Button>
        {!isNew && <Button type="button" variant="outline" disabled={deleted} onClick={() => setConfirm('delete')}>Delete</Button>}
      </div>

      {deleted && <Alert variant="warning"><AlertTitle>This protocol was deleted</AlertTitle><AlertDescription>Saving is disabled.</AlertDescription></Alert>}
      {behind && <Alert variant="info"><AlertTitle>This protocol changed elsewhere (now revision {serverRevision})</AlertTitle><AlertDescription>Your edits are kept; saving will ask you to resolve the conflict.</AlertDescription></Alert>}
      {conflict !== null && (
        <Alert variant="destructive">
          <AlertTitle>Saved by someone else: the protocol is now at revision {conflict}; your edits are not saved.</AlertTitle>
          <AlertDescription>
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setConfirm('reload')}>Reload</Button>
              <Button type="button" variant="destructive" size="sm" disabled={saving || deleted} onClick={() => void save(conflict)}>Overwrite with my version</Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      {error !== null && <ErrorNotice error={error} />}
      {res.error && <ErrorNotice error={res.error} />}
      {errors.general.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>The definition is invalid</AlertTitle>
          <AlertDescription><ul className="list-disc pl-4">{errors.general.map((m, i) => <li key={i}>{m}</li>)}</ul></AlertDescription>
        </Alert>
      )}

      <div className="flex flex-col items-start gap-4 lg:flex-row">
        <PhaseBoard draft={draft} selectedId={selectedId} errors={errors} onChange={update} onSelect={setSelectedId} />
        <aside aria-label="Step details" className="w-full min-w-0 shrink-0 rounded-lg lg:w-96 border bg-card p-4 text-card-foreground">
          {where ? (
            <StepForm draft={draft} pi={where.pi} si={where.si} errors={errors} selfId={selfId} onChange={update} />
          ) : (
            <p className="text-sm text-muted-foreground">Select a step to edit it.</p>
          )}
        </aside>
      </div>

      <ConfirmDialog open={confirm === 'reload'} title="Discard your edits?" confirmLabel="Discard and reload" destructive onConfirm={() => void discardAndReload()} onCancel={() => setConfirm(null)}>
        Your edits are replaced by the server copy.
      </ConfirmDialog>
      <ConfirmDialog open={confirm === 'delete'} title="Delete this protocol?" confirmLabel="Delete" destructive onConfirm={() => void remove()} onCancel={() => setConfirm(null)}>
        Runs of this protocol are not affected.
      </ConfirmDialog>
      <ConfirmDialog open={leaveTo !== null} title="Leave with unsaved changes?" confirmLabel="Leave" destructive onConfirm={() => { const to = leaveTo!; setLeaveTo(null); setLeaveGuard(null); navigate(to); }} onCancel={() => setLeaveTo(null)}>
        Your edits to this protocol are not saved.
      </ConfirmDialog>
    </div>
  );
}
