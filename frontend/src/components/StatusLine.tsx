import { useSyncExternalStore } from 'react';
import { getConnection, watchConnection } from '@/lib/sse';

export function StatusLine() {
  const connection = useSyncExternalStore(watchConnection, getConnection);
  return (
    <div role="status" className="px-4 py-1 text-xs text-warning empty:hidden">
      {connection === 'error' ? 'Live updates disconnected — retrying' : null}
    </div>
  );
}
