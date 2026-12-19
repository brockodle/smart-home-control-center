import { useLayoutEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/**
 * Ensure app paths end with `/` so history + back navigation stay consistent
 * (`/now-playing` vs `/now-playing/` must not fork).
 */

/** Strip a single trailing slash (keeps root `/`). */
export function stripTrailingSlash(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  return pathname.replace(/\/+$/, '') || '/';
}

/** Add a trailing slash (root stays `/`). Leaves query/hash alone — pass pathname only. */
export function withTrailingSlash(pathname: string): string {
  if (!pathname) return '/';
  if (pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname : `${pathname}/`;
}

/**
 * Absolute app path for navigate/NavLink (`/media/up-next/tv` → `/media/up-next/tv/`).
 * Preserves `?query` and `#hash` when present on the full path string.
 */
export function appPath(path: string): string {
  if (!path.startsWith('/')) return path;
  const hashIdx = path.indexOf('#');
  const hash = hashIdx >= 0 ? path.slice(hashIdx) : '';
  const withoutHash = hashIdx >= 0 ? path.slice(0, hashIdx) : path;
  const qIdx = withoutHash.indexOf('?');
  const search = qIdx >= 0 ? withoutHash.slice(qIdx) : '';
  const pathname = qIdx >= 0 ? withoutHash.slice(0, qIdx) : withoutHash;
  return `${withTrailingSlash(pathname)}${search}${hash}`;
}

/** True when this router pathname should redirect to add `/`. */
export function pathnameNeedsTrailingSlash(pathname: string): boolean {
  if (!pathname || pathname === '/') return false;
  if (pathname.endsWith('/')) return false;
  // Skip asset-like last segments (shouldn't hit the router, but be safe).
  const last = pathname.split('/').pop() || '';
  if (last.includes('.')) return false;
  return true;
}

/** Compare app paths ignoring a trailing slash. */
export function pathsEqual(a: string, b: string): boolean {
  return stripTrailingSlash(a) === stripTrailingSlash(b);
}

/** Redirect once (replace) so the URL always has a trailing slash. */
export function EnsureTrailingSlash() {
  const location = useLocation();
  const navigate = useNavigate();

  useLayoutEffect(() => {
    if (!pathnameNeedsTrailingSlash(location.pathname)) return;
    navigate(`${location.pathname}/${location.search}${location.hash}`, { replace: true });
  }, [location.pathname, location.search, location.hash, navigate]);

  return null;
}
