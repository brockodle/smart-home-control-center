/**
 * Match Now Playing / Correct search against the Audible library export
 * (audible-sync) so we get ASIN + Amazon covers instead of weak Open Library hits.
 */
import { config } from '../config.js';
import { upstreamJson } from './http.js';
import { isChapterLikeTitle } from './audiobookChapter.js';
import { amazonImageAtSize, parseAudibleAsin } from './audnexusClient.js';
import {
  matchLibraryBooksByChapter,
  pickUniqueChapterHit,
  type ChapterBookHit,
} from './audibleChapterMatch.js';
import { audiobookDurationMatch, usableAudiobookArtist } from './audiobookDuration.js';
import { audiobookFieldSimilarity, audiobookTitleSimilarity } from './audiobookTitleMatch.js';

export type AudibleLibraryBook = {
  asin: string;
  title: string;
  author: string;
  coverUrl: string | null;
  seriesName: string | null;
  subtitle?: string | null;
  narrator?: string | null;
  lengthInMinutes: number | null;
};

export type AudibleLibrarySearchHit = {
  book: AudibleLibraryBook;
  score: number;
  matchedAs?: string | null;
};

let cache: { at: number; books: AudibleLibraryBook[] } | null = null;
const CACHE_MS = 5 * 60_000;

function titleSimilarity(query: string, candidate: string): number {
  return audiobookTitleSimilarity(query, candidate);
}

export async function loadAudibleLibraryBooks(): Promise<AudibleLibraryBook[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.books;
  const base = config.audibleSync?.url?.replace(/\/$/, '');
  if (!base) return cache?.books || [];
  try {
    const r = await upstreamJson(`${base}/api/library?cached=1`, {}, 15000);
    if (!r.ok || !r.data) return cache?.books || [];
    const data = r.data as { books?: Array<Record<string, unknown>> };
    const books = (data.books || [])
      .map((b) => {
        const asin = parseAudibleAsin(String(b.asin || '')) || '';
        return {
          asin,
          title: String(b.title || '').trim(),
          author: String(b.author || '').trim(),
          coverUrl:
            typeof b.coverUrl === 'string' && b.coverUrl
              ? amazonImageAtSize(b.coverUrl, 320)
              : null,
          seriesName: typeof b.seriesName === 'string' && b.seriesName ? b.seriesName : null,
          subtitle: typeof b.subtitle === 'string' && b.subtitle.trim() ? b.subtitle.trim() : null,
          narrator: typeof b.narrator === 'string' && b.narrator.trim() ? b.narrator.trim() : null,
          lengthInMinutes: typeof b.lengthInMinutes === 'number' ? b.lengthInMinutes : null,
        };
      })
      .filter((b) => b.asin && b.title);
    cache = { at: Date.now(), books };
    return books;
  } catch {
    return cache?.books || [];
  }
}

function bookLengthSec(book: AudibleLibraryBook): number | null {
  return typeof book.lengthInMinutes === 'number' && book.lengthInMinutes > 0
    ? book.lengthInMinutes * 60
    : null;
}

export function toChapterScanBook(book: AudibleLibraryBook) {
  return {
    asin: book.asin,
    title: book.title,
    author: book.author,
    lengthSec: bookLengthSec(book),
  };
}

export function matchAudibleLibraryBook(
  books: AudibleLibraryBook[],
  opts: {
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    /** Full-book duration from HA media_duration (seconds). */
    durationSec?: number | null;
    /** Chromecast / HA device name — ignored when stuffed into artist. */
    deviceName?: string | null;
  }
): { book: AudibleLibraryBook; score: number } | null {
  const album = (opts.album || '').trim();
  const title = (opts.title || '').trim();
  const artist = usableAudiobookArtist(opts.artist, opts.deviceName);
  const searchTitle =
    album && !isChapterLikeTitle(album)
      ? album
      : title && !isChapterLikeTitle(title)
        ? title
        : '';
  const durationSec =
    typeof opts.durationSec === 'number' && opts.durationSec > 60 ? opts.durationSec : null;

  let best: AudibleLibraryBook | null = null;
  let bestScore = 0;
  const durationOnlyHits: AudibleLibraryBook[] = [];

  for (const book of books) {
    let score = 0;
    if (searchTitle) {
      score = audiobookFieldSimilarity(searchTitle, [
        book.title,
        book.subtitle,
        book.seriesName,
      ]);
    }
    if (artist && book.author) {
      const authorSim = titleSimilarity(artist, book.author);
      if (authorSim >= 70) score += 12;
      else if (authorSim < 40 && searchTitle && score < 85) score -= 8;
    }
    const lengthSec = bookLengthSec(book);
    if (durationSec != null && lengthSec != null) {
      const dur = audiobookDurationMatch(durationSec, lengthSec);
      if (!searchTitle) {
        // Chapter-only cast: duration can identify the book, but only if unique.
        if (dur.tight) {
          durationOnlyHits.push(book);
          score = Math.max(score, 90);
        } else if (dur.close && artist) {
          score = Math.max(score, 78);
        }
      } else if (score >= 50) {
        // Reinforce a real title hit — never promote an unrelated title via length alone.
        if (dur.tight) score += 12;
        else if (dur.close) score += 6;
        else if (dur.deltaSec <= 10 * 60) score += 3;
        else if (dur.deltaSec > 45 * 60) score -= 20;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = book;
    }
  }

  // Ambiguous runtimes (e.g. Sandworm ≈ Prisoner of Azkaban ~722m) — refuse duration-only.
  if (!searchTitle && durationOnlyHits.length > 1) {
    if (artist) {
      const authorHits = durationOnlyHits.filter(
        (b) => b.author && titleSimilarity(artist, b.author) >= 70
      );
      if (authorHits.length === 1) {
        return { book: authorHits[0]!, score: 92 };
      }
    }
    return null;
  }

  if (!best || bestScore < 68) return null;
  // Explicit title query must still resemble the chosen book (title/subtitle/series).
  if (
    searchTitle &&
    audiobookFieldSimilarity(searchTitle, [best.title, best.subtitle, best.seriesName]) < 50
  ) {
    return null;
  }
  return { book: best, score: bestScore };
}

export async function matchAudibleLibraryBookWithChapters(
  books: AudibleLibraryBook[],
  opts: {
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    durationSec?: number | null;
    deviceName?: string | null;
  }
): Promise<{ book: AudibleLibraryBook; score: number; matchedAs?: string | null } | null> {
  const sync = matchAudibleLibraryBook(books, opts);
  if (sync) return sync;

  const artist = usableAudiobookArtist(opts.artist, opts.deviceName);
  const query = (opts.title || opts.album || '').trim();
  const chapterHits = await matchLibraryBooksByChapter({
    books: books.map(toChapterScanBook),
    query,
    durationSec: opts.durationSec,
    artist: artist || null,
  });
  const unique = pickChapterBook(books, chapterHits);
  return unique;
}

function pickChapterBook(
  books: AudibleLibraryBook[],
  chapterHits: ChapterBookHit[]
): { book: AudibleLibraryBook; score: number; matchedAs: string } | null {
  const unique = pickUniqueChapterHit(chapterHits);
  if (!unique) return null;
  const book = books.find((b) => b.asin === unique.asin);
  if (!book) return null;
  return {
    book,
    score: Math.max(88, unique.score),
    matchedAs: unique.chapterTitle,
  };
}

export async function searchAudibleLibraryBooks(
  query: string,
  maxResults = 8,
  opts?: { durationSec?: number | null; artist?: string | null; deviceName?: string | null }
): Promise<AudibleLibrarySearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const books = await loadAudibleLibraryBooks();
  const artist = usableAudiobookArtist(opts?.artist, opts?.deviceName);
  const byAsin = new Map<string, AudibleLibrarySearchHit>();
  const remember = (hit: AudibleLibrarySearchHit) => {
    const prev = byAsin.get(hit.book.asin);
    if (!prev || hit.score > prev.score) byAsin.set(hit.book.asin, hit);
  };

  for (const book of books) {
    const titleSim = audiobookFieldSimilarity(q, [
      book.title,
      book.subtitle,
      book.seriesName,
    ]);
    const authorSim = book.author ? titleSimilarity(q, book.author) : 0;
    const narratorSim = book.narrator ? titleSimilarity(q, book.narrator) : 0;
    const score = Math.max(titleSim, authorSim * 0.85, narratorSim * 0.7);
    if (score >= 38) remember({ book, score });
  }

  const chapterHits = await matchLibraryBooksByChapter({
    books: books.map(toChapterScanBook),
    query: q,
    durationSec: opts?.durationSec,
    artist: artist || null,
  });
  for (const ch of chapterHits) {
    const book = books.find((b) => b.asin === ch.asin);
    if (!book) continue;
    remember({
      book,
      score: Math.max(ch.score, 80),
      matchedAs: ch.chapterTitle,
    });
  }

  return [...byAsin.values()].sort((a, b) => b.score - a.score).slice(0, maxResults);
}
