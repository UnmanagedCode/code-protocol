import { useSyncExternalStore } from 'react';
import { getRoute, subscribe, type Route } from '@/lib/route';

export const useRoute = (): Route => useSyncExternalStore(subscribe, getRoute);
