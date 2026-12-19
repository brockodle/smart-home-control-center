import { useEffect, useState } from 'react';
import { emptyModules, loadModules } from './modules';
import type { ModuleFlags } from './types';

export function useModules(): { modules: ModuleFlags; ready: boolean } {
  const [modules, setModules] = useState<ModuleFlags>(emptyModules);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadModules()
      .then((next) => {
        if (!cancelled) setModules(next);
      })
      .catch(() => {
        if (!cancelled) setModules(emptyModules);
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { modules, ready };
}
