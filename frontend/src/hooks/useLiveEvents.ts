import { useEffect, useRef } from 'react';
import { subscribe, type ChangeEvent } from '@/lib/sse';

/** Calls `handler` for every change event while mounted (the latest handler, without resubscribing). */
export function useLiveEvents(handler: (e: ChangeEvent) => void): void {
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => subscribe((e) => latest.current(e)), []);
}
