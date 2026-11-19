import { useCallback, useEffect, useRef, useState } from 'react';
import type { Resource } from './useResource';

/**
 * Like useResource, and `reload` fetches again without going back to "loading": the page keeps
 * showing what it has until the new answer arrives (a failed reload keeps it).
 */
export function useReloadableResource<T>(load: () => Promise<T>): [Resource<T>, () => Promise<void>] {
  const [state, setState] = useState<Resource<T>>({ status: 'loading' });
  const alive = useRef(true);
  // Only the newest request may set the state, so a slow earlier answer cannot overwrite a later one.
  const latest = useRef(0);

  const run = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const data = await load();
      if (alive.current && mine === latest.current) setState({ status: 'ready', data });
    } catch (error) {
      if (alive.current && mine === latest.current) {
        // A reload that fails keeps what the page already shows; only a first load becomes an error.
        setState((current) =>
          current.status === 'ready'
            ? current
            : { status: 'error', error: error instanceof Error ? error : new Error(String(error)) },
        );
      }
    }
  }, [load]);

  useEffect(() => {
    alive.current = true;
    void run();
    return () => {
      alive.current = false;
    };
  }, [run]);

  return [state, run];
}
