import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { onReconnect } from '@/lib/sse';

export interface Resource<T> {
  data?: T;
  error?: ApiError;
  loading: boolean;
  reload: () => Promise<void>;
}

/**
 * The one fetch-into-state path: GETs `path` (null: nothing to load) and keeps the last good data while
 * reloading. A request counter drops a response that a later request has superseded. After the stream
 * reconnects, events may have been missed, so every mounted resource reloads.
 */
export function useResource<T>(path: string | null): Resource<T> {
  const [state, setState] = useState<{ data?: T; error?: ApiError; loading: boolean }>({ loading: path !== null });
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const n = ++seq.current;
    if (path === null) { setState({ loading: false }); return; }
    try {
      const data = await api<T>(path);
      if (n === seq.current) setState({ data, loading: false });
    } catch (e) {
      if (n === seq.current) setState((s) => ({ data: s.data, error: e instanceof ApiError ? e : new ApiError(0, String(e)), loading: false }));
    }
  }, [path]);

  useEffect(() => {
    setState({ loading: path !== null });
    void reload();
    const off = onReconnect(() => { void reload(); });
    return () => { seq.current++; off(); };
  }, [path, reload]);

  return { ...state, reload };
}
