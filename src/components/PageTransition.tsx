import { type ReactNode, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { pageEnterKeyFromPath } from '../lib/interactionPriority';

/** Remounts on top-level section change; fades in after the first paint. */
export default function PageTransition({ children }: { children: ReactNode }) {
  const location = useLocation();
  const pageKey = pageEnterKeyFromPath(location.pathname);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    let outer = 0;
    let inner = 0;
    outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setReady(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, [pageKey]);

  return (
    <div
      key={pageKey}
      className={`page-enter${ready ? ' page-enter--ready' : ''}`}
    >
      {children}
    </div>
  );
}
