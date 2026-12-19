/** Rewrite CDN image URLs through the same-origin image proxy (WebP resize). */

import { withAppBase } from './appBase';
import { isAllowedImageHost } from './imageHostAllowlist';

function stripPublicPrefix(path: string): string {
  return path.startsWith('/picontrol/') || path === '/picontrol'
    ? path.replace(/^\/picontrol/, '') || '/'
    : path;
}

function clampWidth(width?: number): number | undefined {
  if (width == null || !Number.isFinite(width)) return undefined;
  return Math.min(800, Math.max(80, Math.round(width)));
}

/** Proxy an allowed external image URL (optional target width for WebP resize). */
export function optimizedMediaUrl(
  url: string | null | undefined,
  width?: number
): string | null {
  if (!url) return null;
  if (url.includes('/api/image-proxy')) {
    const base = url.startsWith('/') ? withAppBase(stripPublicPrefix(url)) : url;
    const w = clampWidth(width);
    if (!w || /[?&]w=\d+/.test(base)) return base;
    return `${base}${base.includes('?') ? '&' : '?'}w=${w}`;
  }
  // Same-origin API covers (ABS, Jellyfin, HA entity_picture proxies).
  if (url.startsWith('/')) {
    return withAppBase(stripPublicPrefix(url));
  }
  try {
    const u = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    if (!isAllowedImageHost(u.hostname)) return url;
    const w = clampWidth(width);
    const qs = new URLSearchParams({ url: u.toString() });
    if (w) qs.set('w', String(w));
    return withAppBase(`/api/image-proxy?${qs.toString()}`);
  } catch {
    return url;
  }
}

/** @deprecated Prefer optimizedMediaUrl(url, width) for sized WebP. */
export function proxyMediaUrl(url: string | null | undefined): string | null {
  return optimizedMediaUrl(url);
}
