import { useEffect, useRef } from 'react';
import { withAppBase } from './appBase';

type GamebaseEvent = { revision: number };

/** Subscribe to Gamebase SSE revisions — caller should re-fetch GET /. */
export function useGamebaseLiveSync(opts: {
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
      es = new EventSource(withAppBase('/api/gamebase/events'));
      es.addEventListener('gamebase', (ev) => {
        try {
          const data = JSON.parse((ev as MessageEvent).data) as GamebaseEvent;
          if (typeof data.revision === 'number') onRevisionRef.current(data.revision);
        } catch {
          /* ignore */
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (closed) return;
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
