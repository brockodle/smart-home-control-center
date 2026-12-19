import { useEffect, useState } from 'react';

/** Subscribe to a CSS media query; updates on change. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : false
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

/** Pi / Chromium kiosk canvas (~800×480). Tall phones won't match. */
export const KIOSK_MQ = '(max-width: 800px) and (max-height: 520px)';

/** Phone / narrow tall viewports — hamburger nav (not kiosk). */
export const MOBILE_MQ = '(max-width: 640px)';
