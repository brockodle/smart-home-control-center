import { useEffect, useState } from 'react';

/**
 * Becomes true after the browser has painted at least once (double rAF).
 * Use to start enter animations only after layout is committed.
 */
export function usePaintReady(active = true): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active) {
      setReady(false);
      return;
    }
    let cancelled = false;
    let outer = 0;
    let inner = 0;
    outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => {
        if (!cancelled) setReady(true);
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [active]);

  return ready;
}
