export type OpenLibraryBookDto = {
  /** Open Library work or edition key, e.g. `/works/OL45804W`. */
  key: string;
  title: string;
  author: string | null;
  year: string | null;
  coverUrl: string | null;
  overview: string | null;
};

import {
  looksLikeAudiobookCast,
  type AudiobookCastSignals,
} from './audiobookCastHeuristics.js';
export type { AudiobookCastSignals } from './audiobookCastHeuristics.js';
export { looksLikeAudiobookCast, looksLikeBluetoothAudiobookCast } from './audiobookCastHeuristics.js';

/** Detect Audible / Audiobookshelf / audiobook content from HA app / content type / cast shape. */
export function isAudiobookApp(
  appName?: string | null,
  contentType?: string | null,
  opts?: Omit<AudiobookCastSignals, 'appName' | 'contentType'>
): boolean {
  return looksLikeAudiobookCast({
    appName,
    contentType,
    ...opts,
  });
}

export {
  parseAudiobookChapter,
  isChapterLikeTitle,
  audiobookChapterLabel,
} from './audiobookChapter.js';
import { isChapterLikeTitle } from './audiobookChapter.js';

/**
 * Build an Open Library query from cast fields.
 * Prefer album/book title; skip chapter-only titles; keep author.
 */
export function buildAudiobookSearchQuery(opts: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
}): string {
  const album = (opts.album || '').trim();
  const artist = (opts.artist || '').trim();
  const title = (opts.title || '').trim();
  if (album && !isChapterLikeTitle(album)) {
    return [album, artist].filter(Boolean).join(' ').trim();
  }
  if (title && !isChapterLikeTitle(title)) {
    return [title, artist].filter(Boolean).join(' ').trim();
  }
  // Chapter-only cast titles must never become the OL query ("9: The Delegation").
  return artist || '';
}

function coverFromId(coverId: number | undefined | null): string | null {
  if (coverId == null || !Number.isFinite(coverId) || coverId <= 0) return null;
  // M (~180px) is enough for NP / Correct rows; L is a much heavier download.
  return `https://covers.openlibrary.org/b/id/${Math.floor(coverId)}-M.jpg`;
}

function normalizeKey(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith('/works/') || s.startsWith('/books/')) return s;
  if (/^OL\d+[WM]$/i.test(s)) return `/works/${s.toUpperCase()}`;
  return null;
}

export async function searchOpenLibraryBooks(
  query: string,
  maxResults = 8
): Promise<OpenLibraryBookDto[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    const u = new URL('https://openlibrary.org/search.json');
    u.searchParams.set('q', q);
    u.searchParams.set('limit', String(Math.min(Math.max(maxResults, 1), 16)));
    u.searchParams.set('fields', 'key,title,author_name,first_publish_year,cover_i,subtitle');
    const res = await fetch(u.toString(), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      docs?: Array<{
        key?: string;
        title?: string;
        author_name?: string[];
        first_publish_year?: number;
        cover_i?: number;
        subtitle?: string;
      }>;
    };
    const out: OpenLibraryBookDto[] = [];
    for (const doc of data.docs || []) {
      const key = normalizeKey(doc.key || '');
      if (!key || !doc.title) continue;
      out.push({
        key,
        title: doc.title,
        author: doc.author_name?.[0] || null,
        year: doc.first_publish_year ? String(doc.first_publish_year) : null,
        coverUrl: coverFromId(doc.cover_i),
        overview: doc.subtitle || null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function getOpenLibraryWork(key: string): Promise<OpenLibraryBookDto | null> {
  const normalized = normalizeKey(key);
  if (!normalized) return null;
  try {
    const res = await fetch(`https://openlibrary.org${normalized}.json`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      description?: string | { value?: string };
      covers?: number[];
      authors?: Array<{ author?: { key?: string } }>;
      first_publish_date?: string;
    };
    if (!data.title) return null;

    let author: string | null = null;
    const authorKey = data.authors?.[0]?.author?.key;
    if (authorKey) {
      try {
        const aRes = await fetch(`https://openlibrary.org${authorKey}.json`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        });
        if (aRes.ok) {
          const aData = (await aRes.json()) as { name?: string };
          author = aData.name || null;
        }
      } catch {
        /* keep null */
      }
    }

    const desc =
      typeof data.description === 'string'
        ? data.description
        : data.description?.value || null;

    return {
      key: normalized,
      title: data.title,
      author,
      year: data.first_publish_date ? String(data.first_publish_date).slice(0, 4) : null,
      coverUrl: coverFromId(data.covers?.[0]),
      overview: desc,
    };
  } catch {
    return null;
  }
}
