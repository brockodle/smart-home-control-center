/** Rewrite TMDB/TVDB CDN image URLs through the same-origin image proxy. */

import { isAllowedImageHost } from './imageHostAllowlist.js';

export function proxyMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/api/image-proxy')) return url;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return url;
    if (!isAllowedImageHost(u.hostname)) return url;
    return `/api/image-proxy?url=${encodeURIComponent(u.toString())}`;
  } catch {
    return url;
  }
}
