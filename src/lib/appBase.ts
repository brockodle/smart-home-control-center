/** Public path prefix when served behind Caddy at /picontrol (prefix stripped upstream). */
export const PUBLIC_APP_PREFIX = '/picontrol';

/**
 * Runtime app base from the browser URL.
 * - LAN / kiosk at `/` → `''`
 * - Public `https://…/picontrol/…` → `'/picontrol'`
 */
export function getAppBase(): string {
  if (typeof window === 'undefined') return '';
  const path = window.location.pathname || '/';
  if (path === PUBLIC_APP_PREFIX || path.startsWith(`${PUBLIC_APP_PREFIX}/`)) {
    return PUBLIC_APP_PREFIX;
  }
  return '';
}

/** Prefix a root-absolute app path (`/api/...`, `/login`) when under the public base. */
export function withAppBase(path: string): string {
  if (!path.startsWith('/')) return path;
  const base = getAppBase();
  if (!base) return path;
  if (path === base || path.startsWith(`${base}/`)) return path;
  return `${base}${path}`;
}

/** @deprecated alias — prefer withAppBase */
export const apiPath = withAppBase;
