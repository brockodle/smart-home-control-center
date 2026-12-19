import type { Response } from 'express';

/** 1 year — Vite content-hashed `/assets/*` and rarely-touched static media. */
const LONG_TTL_SEC = 31536000;
/** 7 days — misc public files without a content hash. */
const MEDIUM_TTL_SEC = 604800;

/**
 * Cache-Control for Express static SPA assets.
 * Hashed Vite chunks are immutable; HTML always revalidates.
 */
export function staticAssetCacheHeaders(res: Response, filePath: string): void {
  const normalized = filePath.replace(/\\/g, '/');
  const name = normalized.split('/').pop() || '';

  if (name === 'index.html' || name.endsWith('.html')) {
    res.setHeader('Cache-Control', 'no-cache');
    return;
  }

  // Vite emits content-hashed filenames under assets/ (e.g. index-hEdmOOnh.css).
  if (normalized.includes('/assets/')) {
    res.setHeader('Cache-Control', `public, max-age=${LONG_TTL_SEC}, immutable`);
    return;
  }

  // Self-hosted fonts + icon packs (bust via filename or ?v= when needed).
  if (
    /\/(fonts|weather-icons|hub-icons|platform-icons|placeholders)\//.test(normalized) ||
    /\.(woff2?|webp|svg)$/i.test(name)
  ) {
    res.setHeader('Cache-Control', `public, max-age=${LONG_TTL_SEC}, immutable`);
    return;
  }

  // Wallpaper / favicon / parchment — stable paths, refresh weekly.
  if (/\.(png|jpe?g|ico|gif)$/i.test(name)) {
    res.setHeader('Cache-Control', `public, max-age=${MEDIUM_TTL_SEC}`);
    return;
  }

  res.setHeader('Cache-Control', `public, max-age=${MEDIUM_TTL_SEC}`);
}
