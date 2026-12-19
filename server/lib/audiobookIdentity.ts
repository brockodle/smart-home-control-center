/**
 * Stable audiobook identity for Audible casts.
 * Chapter titles must never identify the book; ASIN / album / duration do.
 */
import { parseAudibleAsin } from './audnexusClient.js';
import { isChapterLikeTitle } from './audiobookChapter.js';

export type AudiobookIdentityQuery = {
  mediaContentId?: string | null;
  title?: string | null;
  album?: string | null;
  seriesTitle?: string | null;
  artist?: string | null;
  durationSec?: number | null;
};

/** Prefer ASIN; else album/book title + author + duration bucket (not chapter title). */
export function audiobookBookFingerprint(q: AudiobookIdentityQuery): string {
  const asin = parseAudibleAsin(q.mediaContentId);
  if (asin) return `asin:${asin}`;

  const album = (q.album || q.seriesTitle || '').trim().toLowerCase();
  const title = (q.title || '').trim().toLowerCase();
  const artist = (q.artist || '').trim().toLowerCase();
  const book =
    album && !isChapterLikeTitle(album)
      ? album
      : title && !isChapterLikeTitle(title)
        ? title
        : '';
  const dur =
    typeof q.durationSec === 'number' && q.durationSec > 60
      ? `d${Math.round(q.durationSec / 60)}`
      : '';
  const parts = [book, artist, dur].filter(Boolean);
  return parts.length ? parts.join('|') : 'unknown';
}

function durationBucketMinutes(fp: string): number | null {
  const m = (fp || '').match(/(?:^|\|)d(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * Keep a Correct/Identify audiobook pin across chapter-only casts.
 * Stored `abs:` / `asin:` fingerprints must still apply when live NP only
 * has a duration bucket (`d1312`).
 */
export function audiobookOverrideMatchesFingerprint(
  override: {
    audibleAsin?: string;
    absItemId?: string;
    contentFingerprint?: string;
  },
  currentFp: string
): boolean {
  const fp = (currentFp || '').trim();
  if (!fp || fp === 'unknown') return true;
  const asin = parseAudibleAsin(override.audibleAsin || '') || '';
  const stored =
    (override.contentFingerprint || '').trim() ||
    (asin ? `asin:${asin}` : '') ||
    (override.absItemId ? `abs:${override.absItemId}` : '');
  if (stored && stored === fp) return true;
  if (fp.startsWith('asin:') && asin && `asin:${asin}` === fp) return true;
  const durStored = durationBucketMinutes(stored);
  const durNow = durationBucketMinutes(fp);
  if (durStored != null && durNow != null && Math.abs(durStored - durNow) > 15) return false;
  if (override.absItemId || asin) {
    if (fp.startsWith('abs:') && override.absItemId) return fp === `abs:${override.absItemId}`;
    if (fp.startsWith('asin:')) return Boolean(asin) && `asin:${asin}` === fp;
    return true;
  }
  return false;
}

/** True when fingerprints refer to different books (not chapter-only noise). */
export function audiobookIdentityChanged(
  prev: string | null | undefined,
  next: string
): boolean {
  const a = (prev || '').trim();
  const b = (next || '').trim();
  if (!a || !b) return false;
  if (a === b) return false;
  if (a === 'unknown' || b === 'unknown') return false;
  // Same ASIN → same book even if other fields differ.
  if (a.startsWith('asin:') && b.startsWith('asin:') && a === b) return false;
  if (a.startsWith('asin:') && b.startsWith('asin:') && a !== b) return true;
  // Duration-only vs titled identity: if both have duration buckets that differ a lot.
  const durA = a.match(/\|d(\d+)$/)?.[1] || a.match(/^d(\d+)$/)?.[1];
  const durB = b.match(/\|d(\d+)$/)?.[1] || b.match(/^d(\d+)$/)?.[1];
  if (durA && durB && Math.abs(Number(durA) - Number(durB)) > 15) return true;
  // Book title / artist token change.
  const bookA = a.split('|')[0] || '';
  const bookB = b.split('|')[0] || '';
  if (bookA.startsWith('asin:') || bookB.startsWith('asin:')) return a !== b;
  if (bookA && bookB && bookA !== bookB) return true;
  return a !== b;
}
