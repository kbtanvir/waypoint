import { useEffect, useState, useSyncExternalStore } from 'react';
import { hourStore } from './store';

export const PHONE_QUERY = '(max-width:700px), (max-aspect-ratio:1/1)';

export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query), on = () => setMatch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [query]);
  return match;
}

export const useHour = () => useSyncExternalStore(hourStore.subscribe, hourStore.get);
