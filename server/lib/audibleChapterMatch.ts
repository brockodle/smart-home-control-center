/**
 * Match a chapter title (from an Audible cast or Identify search) against
 * Audnexus chapter lists for owned library books.
 */
import { audiobookChapterLabel, isChapterLikeTitle } from './audiobookChapter.js';
import { audiobookDurationMatch } from './audiobookDuration.js';
import { audiobookTitleSimilarity } from './audiobookTitleMatch.js';
import { getAudnexusChapters, type AudnexusChapterDto } from './audnexusClient.js';

export type ChapterScanBook = {
  asin: string;
  title: string;
  author?: string | null;
  lengthSec?: number | null;
};

export type ChapterBookHit = {
  asin: string;
  title: string;
  author?: string | null;
  chapterTitle: string;
  chapterIndex: number;
  score: number;
};

export type ChapterFetch = (asin: string) => Promise<Pick<AudnexusChapterDto, 'index' | 'title'>[]>;

/** "Chapter 4: The Siege of Gondor" → "The Siege of Gondor"; bare book titles pass through. */
export function chapterSearchNeedle(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const label = audiobookChapterLabel(s);
  if (label && !/^chapter\s+\d+$/i.test(label)) return label;
  if (isChapterLikeTitle(s)) return '';
  return s;
}

export function pickUniqueChapterHit(hits: ChapterBookHit[]): ChapterBookHit | null {
  const ranked = [...hits].filter((h) => h.score >= 72).sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  const top = ranked[0]!;
  if (top.score < 80) return null;
  const otherAsin = ranked.find((h) => h.asin !== top.asin);
  if (!otherAsin) return top;
  if (top.score >= otherAsin.score + 8) return top;
  return null;
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  };
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

/**
 * Scan duration-nearby (or author-filtered) library ASINs for a chapter name.
 * Does not scan the whole library — that would hammer Audnexus on every poll.
 */
export async function matchLibraryBooksByChapter(
  opts: {
    books: ChapterScanBook[];
    query: string;
    durationSec?: number | null;
    artist?: string | null;
    maxBooks?: number;
  },
  fetchChapters: ChapterFetch = getAudnexusChapters
): Promise<ChapterBookHit[]> {
  const needle = chapterSearchNeedle(opts.query);
  if (needle.length < 4) return [];

  let candidates = opts.books.filter((b) => b.asin);
  const dur =
    typeof opts.durationSec === 'number' && opts.durationSec > 60 ? opts.durationSec : null;
  const artist = (opts.artist || '').trim();

  if (dur != null) {
    const nearby = candidates.filter(
      (b) =>
        typeof b.lengthSec === 'number' &&
        b.lengthSec > 0 &&
        audiobookDurationMatch(dur, b.lengthSec).close
    );
    if (nearby.length) {
      candidates = nearby;
    } else {
      candidates = [...candidates]
        .filter((b) => typeof b.lengthSec === 'number' && b.lengthSec > 0)
        .sort((a, b) => Math.abs((a.lengthSec || 0) - dur) - Math.abs((b.lengthSec || 0) - dur))
        .slice(0, 8);
    }
  } else if (artist) {
    const authorHits = candidates.filter(
      (b) => b.author && audiobookTitleSimilarity(artist, b.author) >= 70
    );
    if (authorHits.length && authorHits.length <= 32) candidates = authorHits;
    else return [];
  } else {
    return [];
  }

  candidates = candidates.slice(0, opts.maxBooks ?? 24);
  const scanned = await mapPool(candidates, 5, async (book) => {
    const chapters = await fetchChapters(book.asin);
    let chapterTitle = '';
    let chapterIndex = 0;
    let score = 0;
    for (const ch of chapters) {
      const sim = audiobookTitleSimilarity(needle, ch.title);
      if (sim > score) {
        score = sim;
        chapterTitle = ch.title;
        chapterIndex = ch.index;
      }
    }
    return {
      asin: book.asin,
      title: book.title,
      author: book.author,
      chapterTitle,
      chapterIndex,
      score,
    };
  });

  return scanned.filter((x) => x.score >= 72).sort((a, b) => b.score - a.score);
}
