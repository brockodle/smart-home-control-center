import { useEffect, useRef } from 'react';
import { withAppBase } from './appBase';

type UpNextEvent = { revision: number };

/**
 * Subscribe to Up Next change events (SSE). Calls onRevision when another
 * client (or this one) mutates the shared queue — caller should re-fetch GET /.
 */
export function useUpNextLiveSync(opts: {
  enabled?: boolean;
  onRevision: (revision: number) => void;
}) {
  const enabled = opts.enabled !== false;
  const onRevisionRef = useRef(opts.onRevision);
  onRevisionRef.current = opts.onRevision;

  useEffect(() => {
    if (!enabled) return;

    let es: EventSource | null = null;
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource(withAppBase('/api/up-next/events'));
      es.addEventListener('up-next', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as UpNextEvent;
          if (typeof data.revision === 'number') onRevisionRef.current(data.revision);
        } catch {
          /* ignore malformed */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (closed) return;
        // EventSource reconnects on its own for most errors; if fully closed, retry.
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, 3000);
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [enabled]);
}
