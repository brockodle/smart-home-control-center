import { TtlLruCache } from './ttlLruCache.js';
export type AudnexusBookDto = {
  asin: string;
  title: string;
  author: string | null;
  narrators: string[];
  year: string | null;
  coverUrl: string | null;
  overview: string | null;
  seriesName: string | null;
  seriesPosition: string | null;
  subtitle: string | null;
  /** Full-book runtime from Audnexus when available. */
  runtimeLengthSec?: number | null;
};

/** Audible product ids: classic `B0…` ASINs, or ISBN-10-style 10-char ids Audible also uses. */
export function parseAudibleAsin(raw?: string | null): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  const b0 = s.match(/\b(B0[A-Z0-9]{8})\b/i);
  if (b0?.[1]) return b0[1].toUpperCase();
  // e.g. Return of the King → 1705047599 (not a B0 ASIN, still the Audible product id)
  const isbn = s.match(/(?:^|[^A-Z0-9])([0-9]{9}[0-9Xx])(?![A-Z0-9])/i);
  if (isbn?.[1]) return isbn[1].toUpperCase();
  return null;
}

/**
 * Amazon CDN serves resized variants via `._SL{n}_` before the extension.
 * Full Audnexus covers are often 500KB+; SL320 is ~25KB and enough for NP chrome.
 */
export function amazonImageAtSize(
  url: string | null | undefined,
  size: 160 | 320 | 500 = 320
): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (!host.endsWith('media-amazon.com') && !host.endsWith('ssl-images-amazon.com')) {
      return url;
    }
    let path = u.pathname;
    // Drop any existing size / UX tokens: ._SL500_ ._UX342_ ._SX300_
    path = path.replace(/\._[A-Z]{2}\d+_/g, '');
    path = path.replace(/(\.[a-zA-Z0-9]+)$/, `._SL${size}_$1`);
    u.pathname = path;
    return u.toString();
  } catch {
    return url;
  }
}

export async function getAudnexusBook(asin: string): Promise<AudnexusBookDto | null> {
  const id = parseAudibleAsin(asin);
  if (!id) return null;
  try {
    const res = await fetch(`https://api.audnex.us/books/${id}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TouchscreenHome/1.0 (homelab; now-playing audiobook enrichment)',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      asin?: string;
      title?: string;
      subtitle?: string;
      description?: string;
      summary?: string;
      image?: string;
      copyright?: number;
      releaseDate?: string;
      runtimeLengthMin?: number;
      runtime_length_min?: number;
      authors?: Array<{ name?: string }>;
      narrators?: Array<{ name?: string }>;
      seriesPrimary?: { name?: string; position?: string };
    };
    if (!data.title) return null;
    const year =
      data.copyright && data.copyright > 0
        ? String(data.copyright)
        : data.releaseDate
          ? String(data.releaseDate).slice(0, 4)
          : null;
    const overview = (data.description || data.summary || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const runtimeMin = data.runtimeLengthMin || data.runtime_length_min;
    return {
      asin: (data.asin || id).toUpperCase(),
      title: data.title,
      author: data.authors?.[0]?.name || null,
      narrators: (data.narrators || []).map((n) => n.name || '').filter(Boolean),
      year,
      coverUrl: amazonImageAtSize(data.image || null, 320),
      overview: overview || null,
      seriesName: data.seriesPrimary?.name || null,
      seriesPosition: data.seriesPrimary?.position || null,
      subtitle: data.subtitle || null,
      runtimeLengthSec:
        typeof runtimeMin === 'number' && runtimeMin > 0 ? runtimeMin * 60 : null,
    };
  } catch {
    return null;
  }
}

export type AudnexusChapterDto = {
  index: number;
  title: string;
  startOffsetSec: number;
  lengthSec: number;
};

const CHAPTER_CACHE_MS = 60 * 60 * 1000;
const chapterCache = new TtlLruCache<AudnexusChapterDto[]>({
  maxEntries: 100,
  ttlMs: CHAPTER_CACHE_MS,
});

/** Audnexus chapter map for converting chapter-local HA position → book timeline. */
export async function getAudnexusChapters(asin: string): Promise<AudnexusChapterDto[]> {
  const id = parseAudibleAsin(asin);
  if (!id) return [];
  const cached = chapterCache.get(id);
  if (cached) return cached;
  try {
    const res = await fetch(`https://api.audnex.us/books/${id}/chapters`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'TouchscreenHome/1.0 (homelab; audible progress sync)',
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      chapterCache.set(id, []);
      return [];
    }
    const data = (await res.json()) as {
      chapters?: Array<{
        startOffsetMs?: number;
        lengthMs?: number;
        title?: string;
      }>;
    };
    const chapters = (data.chapters || []).map((ch, i) => ({
      index: i + 1,
      title: String(ch.title || `Chapter ${i + 1}`),
      startOffsetSec: Math.max(0, (Number(ch.startOffsetMs) || 0) / 1000),
      lengthSec: Math.max(0, (Number(ch.lengthMs) || 0) / 1000),
    }));
    chapterCache.set(id, chapters);
    return chapters;
  } catch {
    return [];
  }
}
