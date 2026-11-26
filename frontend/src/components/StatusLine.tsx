import { useSyncExternalStore } from 'react';
import { getConnection, watchConnection } from '@/lib/sse';

export function StatusLine() {
  const connection = useSyncExternalStore(watchConnection, getConnection);
  return (
    <div role="status" className="border-t border-warning/50 bg-warning/20 px-4 py-1 text-xs text-foreground empty:hidden">
      {connection === 'error' ? 'Live updates disconnected — retrying' : null}
    </div>
  );
}
