import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ErrorNotice';
import { useLiveEvents } from '@/hooks/useLiveEvents';
import { useResource } from '@/hooks/useResource';
import { endpoints } from '@/lib/endpoints';
import { when } from '@/lib/format';
import { go } from '@/lib/route';
import type { ProtocolSummary } from '@/lib/types';

export function ProtocolList() {
  const res = useResource<{ protocols: ProtocolSummary[] }>(endpoints.protocols);
  useLiveEvents((e) => { if (e.type === 'protocol') void res.reload(); });
  const rows = res.data?.protocols;
  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Protocols</h2>
        <Button type="button" onClick={() => go({ view: 'protocol', id: 'new' })}>New protocol</Button>
      </div>
      {res.error && <ErrorNotice error={res.error} />}
      {rows && rows.length === 0 && <p className="text-sm text-muted-foreground">No protocols yet.</p>}
      <ul className="grid gap-2">
        {rows?.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              data-protocol-id={p.id}
              onClick={() => go({ view: 'protocol', id: p.id })}
              className="grid w-full gap-1 rounded-lg border bg-card p-3 text-left text-card-foreground hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="font-medium">{p.name}</span>
              {p.description && <span className="line-clamp-2 text-sm text-muted-foreground">{p.description}</span>}
              <span className="text-xs text-muted-foreground">
                {p.phases} {p.phases === 1 ? 'phase' : 'phases'} · {p.steps} {p.steps === 1 ? 'step' : 'steps'} · rev {p.revision} · updated {when(p.updatedAt)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
