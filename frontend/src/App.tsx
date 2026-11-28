import { ProtocolEditor } from '@/components/editor/ProtocolEditor';
import { ProtocolList } from '@/components/editor/ProtocolList';
import { RunList } from '@/components/runs/RunList';
import { RunDetail } from '@/components/runs/RunView';
import { StatusLine } from '@/components/StatusLine';
import { Button } from '@/components/ui/button';
import { useRoute } from '@/hooks/useRoute';
import { go, type Route } from '@/lib/route';

const section = (r: Route): 'protocols' | 'runs' => (r.view === 'protocols' || r.view === 'protocol' ? 'protocols' : 'runs');

export function App() {
  const route = useRoute();
  const active = section(route);
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-6 border-b px-4 py-2">
        <h1 className="text-lg font-semibold">Code Protocol</h1>
        <nav aria-label="Sections" className="flex gap-1">
          <Button type="button" variant={active === 'protocols' ? 'secondary' : 'ghost'} size="sm" aria-current={active === 'protocols' ? 'page' : undefined} onClick={() => go({ view: 'protocols' })}>Protocols</Button>
          <Button type="button" variant={active === 'runs' ? 'secondary' : 'ghost'} size="sm" aria-current={active === 'runs' ? 'page' : undefined} onClick={() => go({ view: 'runs', status: 'active' })}>Runs</Button>
        </nav>
      </header>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-4">
        {route.view === 'protocols' && <ProtocolList />}
        {route.view === 'protocol' && <ProtocolEditor key={route.id} id={route.id} />}
        {route.view === 'runs' && <RunList status={route.status} />}
        {route.view === 'run' && <RunDetail key={route.id} id={route.id} stepId={route.step} />}
      </main>
      <StatusLine />
    </div>
  );
}
