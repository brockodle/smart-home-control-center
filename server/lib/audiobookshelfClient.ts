import { config } from '../config.js';
import { isChapterLikeTitle } from './audiobookChapter.js';
import { matchLibraryBooksByChapter, pickUniqueChapterHit } from './audibleChapterMatch.js';
import { audiobookDurationMatch, usableAudiobookArtist } from './audiobookDuration.js';
import {
  audiobookFieldSimilarity,
  audiobookTitleSimilarity,
} from './audiobookTitleMatch.js';
import { parseAudibleAsin } from './audnexusClient.js';
import { upstreamJson } from './http.js';

export type AbsLibrary = {
  id: string;
  name: string;
  mediaType?: string;
};

export type AbsLibraryItem = {
  id: string;
  libraryId?: string;
  mediaType?: string;
  media?: {
    metadata?: {
      title?: string;
      subtitle?: string;
      titleIgnorePrefix?: string;
      authorName?: string;
      author?: string;
      authors?: Array<{ name?: string } | string>;
      narrators?: string[];
      narratorName?: string;
      publishedYear?: string;
      asin?: string;
      isbn?: string;
      /** e.g. "The Rampart Trilogy #1" — preferred over `series`. */
      seriesName?: string;
      series?: string | { name?: string } | null;
      description?: string;
      genres?: string[] | string;
    };
    coverPath?: string | null;
    duration?: number;
  };
  recentEpisode?: { id?: string; title?: string } | null;
};

/** Parse ABS `seriesName` like "Harry Potter … #1" → base name + sequence. */
export function parseAbsSeriesName(raw?: string | null): {
  seriesName: string | null;
  sequence: number | null;
} {
  const s = String(raw || '').trim();
  if (!s) return { seriesName: null, sequence: null };
  const m = s.match(/^(.*?)\s*#(\d+(?:\.\d+)?)\s*$/);
  if (m?.[1]) {
    return { seriesName: normalizeSeriesLabel(m[1]), sequence: Number(m[2]) };
  }
  return { seriesName: normalizeSeriesLabel(s), sequence: null };
}

/** Drop trailing " Series" so Audible + title-inferred labels group together. */
export function normalizeSeriesLabel(name: string): string {
  return String(name || '')
    .replace(/\s+Series$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Infer series from audiobook titles when ABS left `seriesName` empty.
 * e.g. "Out of House and Home: Fred, the Vampire Accountant Series, Book 7 (Unabridged)"
 */
export function inferSeriesFromTitle(title?: string | null): {
  seriesName: string | null;
  sequence: number | null;
} {
  const raw = String(title || '')
    .replace(/\s*\((?:unabridged|abridged)\)\s*$/i, '')
    .trim();
  if (!raw) return { seriesName: null, sequence: null };

  // "…: <Series> Series, Book N" or "…: <Series>, Book N"
  const colonSeriesBook = raw.match(
    /:\s*(.+?)\s*(?:Series)?,\s*Book\s+(\d+(?:\.\d+)?)\s*$/i
  );
  if (colonSeriesBook?.[1]) {
    return {
      seriesName: normalizeSeriesLabel(colonSeriesBook[1]),
      sequence: Number(colonSeriesBook[2]),
    };
  }

  // "<Series> Series, Book N" (title is mostly the series marker)
  const seriesBook = raw.match(/^(.+?)\s+Series,\s*Book\s+(\d+(?:\.\d+)?)\s*$/i);
  if (seriesBook?.[1]) {
    return {
      seriesName: normalizeSeriesLabel(seriesBook[1]),
      sequence: Number(seriesBook[2]),
    };
  }

  // "Title (Series Name #3)" / "Title (Series Name, Book 3)"
  const parenHash = raw.match(/\(([^)]+?)\s*#(\d+(?:\.\d+)?)\s*\)\s*$/);
  if (parenHash?.[1]) {
    return {
      seriesName: normalizeSeriesLabel(parenHash[1]),
      sequence: Number(parenHash[2]),
    };
  }
  const parenBook = raw.match(/\(([^)]+?),\s*Book\s+(\d+(?:\.\d+)?)\s*\)\s*$/i);
  if (parenBook?.[1]) {
    return {
      seriesName: normalizeSeriesLabel(parenBook[1]),
      sequence: Number(parenBook[2]),
    };
  }

  return { seriesName: null, sequence: null };
}

/** Libation SeriesOrder like "7 : Fred, the Vampire Accountant" */
export function parseSeriesOrder(raw?: string | null): number | null {
  const m = String(raw || '')
    .trim()
    .match(/^(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : null;
}

export function itemSeriesName(item: AbsLibraryItem): string | null {
  const m = item.media?.metadata;
  if (m?.seriesName) {
    const parsed = parseAbsSeriesName(m.seriesName);
    if (parsed.seriesName) return parsed.seriesName;
  }
  const series = m?.series;
  if (typeof series === 'string' && series.trim()) return normalizeSeriesLabel(series);
  if (series && typeof series === 'object' && series.name) {
    return normalizeSeriesLabel(String(series.name));
  }
  return inferSeriesFromTitle(m?.title).seriesName;
}

export function itemSeriesSequence(item: AbsLibraryItem): number | null {
  const m = item.media?.metadata;
  if (m?.seriesName) {
    const seq = parseAbsSeriesName(m.seriesName).sequence;
    if (seq != null) return seq;
  }
  return inferSeriesFromTitle(m?.title).sequence;
}

export function itemGenres(item: AbsLibraryItem): string[] {
  const raw = item.media?.metadata?.genres;
  if (Array.isArray(raw)) {
    return raw
      .flatMap((g) => String(g).split(/[,;|]/))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string' && raw.trim()) {
    return raw
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

export function itemDescription(item: AbsLibraryItem): string | null {
  const d = item.media?.metadata?.description;
  return typeof d === 'string' && d.trim() ? d.trim() : null;
}

export type AbsAudioTrack = {
  index?: number;
  startOffset?: number;
  duration?: number;
  title?: string;
  contentUrl?: string;
  mimeType?: string;
};

export type AbsPlaySession = {
  id?: string;
  libraryItemId?: string;
  displayTitle?: string;
  displayAuthor?: string;
  currentTime?: number;
  startTime?: number;
  duration?: number;
  audioTracks?: AbsAudioTrack[];
};

export function audiobookshelfConfigured(): boolean {
  return Boolean(config.audiobookshelf.url && config.audiobookshelf.apiKey);
}

export function absHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${config.audiobookshelf.apiKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

function absUrl(path: string): string {
  const base = config.audiobookshelf.url.replace(/\/$/, '');
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${base}${p}`;
}

export { absUrl };

/** Absolute stream URL Cast/HA can fetch (token in query — devices cannot send Bearer). */
export function absStreamUrl(contentUrl: string): string {
  const base = config.audiobookshelf.url.replace(/\/$/, '');
  const path = contentUrl.startsWith('/') ? contentUrl : `/${contentUrl}`;
  // Preserve path segments; encode spaces etc. via URL constructor
  const u = new URL(path, `${base}/`);
  u.searchParams.set('token', config.audiobookshelf.apiKey);
  return u.toString();
}

export function itemTitle(item: AbsLibraryItem): string {
  return item.media?.metadata?.title || item.recentEpisode?.title || 'Untitled';
}

export function itemSubtitle(item: AbsLibraryItem): string | null {
  const s = item.media?.metadata?.subtitle;
  return typeof s === 'string' && s.trim() ? s.trim() : null;
}

export function itemNarrator(item: AbsLibraryItem): string | null {
  const m = item.media?.metadata;
  if (typeof m?.narratorName === 'string' && m.narratorName.trim()) return m.narratorName.trim();
  if (Array.isArray(m?.narrators) && m.narrators[0]) return String(m.narrators[0]).trim() || null;
  return null;
}

export function itemAuthor(item: AbsLibraryItem): string {
  const m = item.media?.metadata;
  if (m?.authorName) return m.authorName;
  if (m?.author) return m.author;
  const authors = m?.authors;
  if (Array.isArray(authors) && authors.length) {
    const first = authors[0];
    if (typeof first === 'string') return first;
    if (first && typeof first === 'object' && first.name) return first.name;
  }
  return m?.narrators?.[0] || '';
}

export async function listAbsLibraries(): Promise<{
  ok: boolean;
  status: number;
  libraries: AbsLibrary[];
  error?: string;
}> {
  const r = await upstreamJson(absUrl('/api/libraries'), { headers: absHeaders() });
  if (!r.ok || !r.data) {
    return {
      ok: false,
      status: r.status,
      libraries: [],
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to list libraries'),
    };
  }
  const raw = r.data as { libraries?: AbsLibrary[] } | AbsLibrary[];
  const libraries = Array.isArray(raw) ? raw : raw.libraries || [];
  return { ok: true, status: r.status, libraries };
}

export async function listAbsLibraryItems(
  libraryId: string,
  opts: { page?: number; limit?: number; sort?: string } = {}
): Promise<{
  ok: boolean;
  status: number;
  results: AbsLibraryItem[];
  total: number;
  error?: string;
}> {
  const page = Math.max(0, opts.page ?? 0);
  const limit = Math.min(200, Math.max(1, opts.limit ?? 10));
  const params = new URLSearchParams({
    limit: String(limit),
    page: String(page),
    sort: opts.sort || 'media.metadata.title',
    minified: '1',
  });
  const r = await upstreamJson(
    absUrl(`/api/libraries/${encodeURIComponent(libraryId)}/items?${params}`),
    { headers: absHeaders() }
  );
  if (!r.ok || !r.data) {
    return {
      ok: false,
      status: r.status,
      results: [],
      total: 0,
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to list items'),
    };
  }
  const data = r.data as { results?: AbsLibraryItem[]; total?: number };
  return {
    ok: true,
    status: r.status,
    results: data.results || [],
    total: typeof data.total === 'number' ? data.total : data.results?.length || 0,
  };
}

export async function listAbsInProgress(limit = 12): Promise<{
  ok: boolean;
  status: number;
  items: AbsLibraryItem[];
  error?: string;
}> {
  const params = new URLSearchParams({ limit: String(Math.min(50, Math.max(1, limit))) });
  const r = await upstreamJson(absUrl(`/api/me/items-in-progress?${params}`), {
    headers: absHeaders(),
  });
  if (!r.ok || !r.data) {
    return {
      ok: false,
      status: r.status,
      items: [],
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to load in-progress'),
    };
  }
  const data = r.data as { libraryItems?: AbsLibraryItem[] };
  return { ok: true, status: r.status, items: data.libraryItems || [] };
}

/** Soft = DB only; hard = also delete files under the audiobooks folder. */
export async function deleteAbsLibraryItem(
  itemId: string,
  opts: { hard?: boolean } = {}
): Promise<{ ok: boolean; status: number; error?: string }> {
  const hard = opts.hard !== false;
  const qs = hard ? '?hard=1' : '';
  const r = await upstreamJson(absUrl(`/api/items/${encodeURIComponent(itemId)}${qs}`), {
    method: 'DELETE',
    headers: absHeaders(),
  });
  if (!r.ok) {
    return {
      ok: false,
      status: r.status,
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to delete item'),
    };
  }
  return { ok: true, status: r.status };
}

export async function startAbsPlaySession(itemId: string): Promise<{
  ok: boolean;
  status: number;
  session: AbsPlaySession | null;
  error?: string;
}> {
  const r = await upstreamJson(absUrl(`/api/items/${encodeURIComponent(itemId)}/play`), {
    method: 'POST',
    headers: absHeaders(),
    body: JSON.stringify({
      deviceInfo: {
        deviceId: 'rpi-control-center',
        clientName: 'Smart Home Control Center',
        clientVersion: '1.0.0',
      },
      mediaPlayer: 'homeassistant',
      forceDirectPlay: true,
      supportedMimeTypes: [
        'audio/mpeg',
        'audio/mp4',
        'audio/flac',
        'audio/x-m4a',
        'audio/aac',
        'audio/ogg',
        'audio/webm',
      ],
    }),
  });
  if (!r.ok || !r.data) {
    return {
      ok: false,
      status: r.status,
      session: null,
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to start playback session'),
    };
  }
  return { ok: true, status: r.status, session: r.data as AbsPlaySession };
}

export async function syncAbsPlaySession(
  sessionId: string,
  body: { currentTime: number; timeListened?: number; duration?: number }
): Promise<{ ok: boolean; status: number; error?: string }> {
  const r = await upstreamJson(absUrl(`/api/session/${encodeURIComponent(sessionId)}/sync`), {
    method: 'POST',
    headers: absHeaders(),
    body: JSON.stringify({
      currentTime: Math.max(0, body.currentTime),
      timeListened: Math.max(0, body.timeListened ?? 0),
      ...(typeof body.duration === 'number' && body.duration > 0
        ? { duration: body.duration }
        : {}),
    }),
  });
  return {
    ok: r.ok,
    status: r.status,
    error: r.ok ? undefined : r.error || (typeof r.text === 'string' ? r.text : 'sync failed'),
  };
}

export async function closeAbsPlaySession(
  sessionId: string,
  body: { currentTime: number; timeListened?: number; duration?: number } = {
    currentTime: 0,
  }
): Promise<{ ok: boolean; status: number; error?: string }> {
  const r = await upstreamJson(absUrl(`/api/session/${encodeURIComponent(sessionId)}/close`), {
    method: 'POST',
    headers: absHeaders(),
    body: JSON.stringify({
      currentTime: Math.max(0, body.currentTime),
      timeListened: Math.max(0, body.timeListened ?? 0),
      ...(typeof body.duration === 'number' && body.duration > 0
        ? { duration: body.duration }
        : {}),
    }),
  });
  return {
    ok: r.ok,
    status: r.status,
    error: r.ok ? undefined : r.error || (typeof r.text === 'string' ? r.text : 'close failed'),
  };
}

export type AbsMediaProgress = {
  libraryItemId?: string;
  currentTime?: number;
  duration?: number;
  progress?: number;
  isFinished?: boolean;
};

export async function getAbsMediaProgress(itemId: string): Promise<{
  ok: boolean;
  status: number;
  progress: AbsMediaProgress | null;
  error?: string;
}> {
  const r = await upstreamJson(absUrl(`/api/me/progress/${encodeURIComponent(itemId)}`), {
    headers: absHeaders(),
  });
  if (r.status === 404) {
    return { ok: true, status: 404, progress: null };
  }
  if (!r.ok) {
    return {
      ok: false,
      status: r.status,
      progress: null,
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to load progress'),
    };
  }
  return { ok: true, status: r.status, progress: (r.data || null) as AbsMediaProgress | null };
}

export async function setAbsMediaProgress(
  itemId: string,
  body: {
    currentTime: number;
    duration?: number | null;
    progress?: number | null;
    isFinished?: boolean;
  }
): Promise<{ ok: boolean; status: number; error?: string }> {
  const currentTime = Math.max(0, Number(body.currentTime) || 0);
  const duration =
    typeof body.duration === 'number' && body.duration > 0 ? body.duration : undefined;
  const progress =
    typeof body.progress === 'number'
      ? Math.min(1, Math.max(0, body.progress))
      : duration
        ? Math.min(1, currentTime / duration)
        : undefined;
  const isFinished =
    body.isFinished ?? Boolean(duration && currentTime >= duration * 0.98);
  const r = await upstreamJson(absUrl(`/api/me/progress/${encodeURIComponent(itemId)}`), {
    method: 'PATCH',
    headers: absHeaders(),
    body: JSON.stringify({
      currentTime,
      ...(duration != null ? { duration } : {}),
      ...(progress != null ? { progress } : {}),
      isFinished,
    }),
  });
  return {
    ok: r.ok,
    status: r.status,
    error: r.ok ? undefined : r.error || (typeof r.text === 'string' ? r.text : 'progress update failed'),
  };
}

type AsinIndexCache = { at: number; byAsin: Map<string, AbsLibraryItem>; items: AbsLibraryItem[] };
let asinIndexCache: AsinIndexCache | null = null;
const ASIN_INDEX_TTL_MS = 60_000;

function absTitleSimilarity(query: string, candidate: string): number {
  return audiobookTitleSimilarity(query, candidate);
}

function itemMatchFields(item: AbsLibraryItem): string[] {
  return [
    itemTitle(item),
    itemSubtitle(item),
    itemSeriesName(item),
    item.media?.metadata?.titleIgnorePrefix,
  ].filter((s): s is string => Boolean(s && String(s).trim()));
}

/** Build ASIN → library item map + full book list (briefly cached). */
export async function buildAbsAsinIndex(): Promise<Map<string, AbsLibraryItem>> {
  const packed = await buildAbsBookIndex();
  return packed.byAsin;
}

async function buildAbsBookIndex(): Promise<{
  byAsin: Map<string, AbsLibraryItem>;
  items: AbsLibraryItem[];
}> {
  if (asinIndexCache && Date.now() - asinIndexCache.at < ASIN_INDEX_TTL_MS) {
    return { byAsin: asinIndexCache.byAsin, items: asinIndexCache.items };
  }
  const byAsin = new Map<string, AbsLibraryItem>();
  const items: AbsLibraryItem[] = [];
  const libs = await listAbsLibraries();
  if (!libs.ok) {
    asinIndexCache = { at: Date.now(), byAsin, items };
    return { byAsin, items };
  }
  for (const lib of libs.libraries) {
    if (lib.mediaType && lib.mediaType !== 'book') continue;
    let page = 0;
    let total = Number.POSITIVE_INFINITY;
    while (page * 100 < total && page < 40) {
      const batch = await listAbsLibraryItems(lib.id, { page, limit: 100 });
      if (!batch.ok) break;
      total = batch.total;
      for (const item of batch.results) {
        items.push(item);
        const asin = String(item.media?.metadata?.asin || '')
          .trim()
          .toUpperCase();
        if (asin && !byAsin.has(asin)) byAsin.set(asin, item);
      }
      if (!batch.results.length) break;
      page += 1;
    }
  }
  asinIndexCache = { at: Date.now(), byAsin, items };
  return { byAsin, items };
}

export function invalidateAbsAsinIndex(): void {
  asinIndexCache = null;
}

/** Test helper — seed the in-memory ABS book index without hitting the API. */
export function setAbsBookIndexForTests(items: AbsLibraryItem[]): void {
  const byAsin = new Map<string, AbsLibraryItem>();
  for (const item of items) {
    const asin = String(item.media?.metadata?.asin || '')
      .trim()
      .toUpperCase();
    if (asin && !byAsin.has(asin)) byAsin.set(asin, item);
  }
  asinIndexCache = { at: Date.now(), byAsin, items: [...items] };
}

export async function findAbsItemByAsin(asin: string): Promise<AbsLibraryItem | null> {
  const id = String(asin || '')
    .trim()
    .toUpperCase();
  if (!id) return null;
  const index = await buildAbsAsinIndex();
  return index.get(id) || null;
}

/**
 * Fuzzy-match an ABS library book by title/author/album and optional full-book duration.
 * Used when Audible cast metadata is chapter-noisy but media_duration is the full book.
 */
export async function matchAbsLibraryItem(opts: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
}): Promise<{ item: AbsLibraryItem; score: number } | null> {
  const { items } = await buildAbsBookIndex();
  if (!items.length) return null;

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

  let best: AbsLibraryItem | null = null;
  let bestScore = 0;
  const durationOnlyHits: AbsLibraryItem[] = [];
  for (const item of items) {
    const bookAuthor = itemAuthor(item);
    let score = 0;
    if (searchTitle) score = audiobookFieldSimilarity(searchTitle, itemMatchFields(item));
    if (artist && bookAuthor) {
      const authorSim = absTitleSimilarity(artist, bookAuthor);
      if (authorSim >= 70) score += 12;
      else if (authorSim < 40 && searchTitle && score < 85) score -= 8;
    }
    const absDur = Number(item.media?.duration) || 0;
    if (durationSec != null && absDur > 60) {
      const dur = audiobookDurationMatch(durationSec, absDur);
      if (!searchTitle) {
        if (dur.tight) {
          durationOnlyHits.push(item);
          score = Math.max(score, 90);
        } else if (dur.close && artist) {
          score = Math.max(score, 78);
        }
      } else if (score >= 50) {
        if (dur.tight) score += 12;
        else if (dur.close) score += 6;
        else if (dur.deltaSec <= 600) score += 3;
        else if (dur.deltaSec > 2700) score -= 20;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (!searchTitle && durationOnlyHits.length > 1) {
    if (artist) {
      const authorHits = durationOnlyHits.filter(
        (it) => itemAuthor(it) && absTitleSimilarity(artist, itemAuthor(it)) >= 70
      );
      if (authorHits.length === 1) {
        return { item: authorHits[0]!, score: 92 };
      }
    }
    return null;
  }
  if (!best || bestScore < 68) return null;
  if (searchTitle && audiobookFieldSimilarity(searchTitle, itemMatchFields(best)) < 50) return null;
  return { item: best, score: bestScore };
}

function absItemsToChapterScan(items: AbsLibraryItem[]) {
  return items
    .map((item) => {
      const asin = parseAudibleAsin(item.media?.metadata?.asin || '');
      if (!asin) return null;
      const length = Number(item.media?.duration) || 0;
      return {
        asin,
        title: itemTitle(item),
        author: itemAuthor(item) || null,
        lengthSec: length > 0 ? length : null,
      };
    })
    .filter((b): b is NonNullable<typeof b> => Boolean(b));
}

export async function matchAbsLibraryItemWithChapters(opts: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
}): Promise<{ item: AbsLibraryItem; score: number; matchedAs?: string | null } | null> {
  const sync = await matchAbsLibraryItem(opts);
  if (sync) return sync;
  const { items } = await buildAbsBookIndex();
  if (!items.length) return null;
  const hits = await matchLibraryBooksByChapter({
    books: absItemsToChapterScan(items),
    query: (opts.title || opts.album || '').trim(),
    durationSec: opts.durationSec,
    artist: usableAudiobookArtist(opts.artist, opts.deviceName) || null,
  });
  const unique = pickUniqueChapterHit(hits);
  if (!unique) return null;
  const item = items.find((it) => parseAudibleAsin(it.media?.metadata?.asin || '') === unique.asin);
  if (!item) return null;
  return { item, score: Math.max(88, unique.score), matchedAs: unique.chapterTitle };
}

function asLibraryItem(raw: unknown): AbsLibraryItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as AbsLibraryItem & { libraryItem?: AbsLibraryItem };
  if (rec.media || rec.id) return rec;
  if (rec.libraryItem?.id) return rec.libraryItem;
  return null;
}

export async function getAbsLibraryItem(itemId: string): Promise<AbsLibraryItem | null> {
  const id = String(itemId || '').trim();
  if (!id) return null;
  const r = await upstreamJson(absUrl(`/api/items/${encodeURIComponent(id)}`), {
    headers: absHeaders(),
  });
  if (!r.ok || !r.data) return null;
  return asLibraryItem(r.data);
}

export type AbsSearchHit = {
  item: AbsLibraryItem;
  score: number;
  matchedAs?: string | null;
};

/**
 * Official ABS library search (`GET /api/libraries/:id/search`) plus local
 * fuzzy rank so series / subtitle / narrator fields are observed.
 */
export async function searchAbsLibrary(
  query: string,
  maxResults = 8,
  opts?: { durationSec?: number | null; artist?: string | null; deviceName?: string | null }
): Promise<AbsSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const byId = new Map<string, AbsSearchHit>();
  const remember = (item: AbsLibraryItem | null, score: number, matchedAs?: string | null) => {
    if (!item?.id) return;
    const prev = byId.get(item.id);
    const nextScore = Math.max(score, prev?.score || 0);
    if (!prev || nextScore > prev.score) {
      byId.set(item.id, { item, score: nextScore, matchedAs: matchedAs || prev?.matchedAs || null });
    }
  };

  const libs = await listAbsLibraries();
  if (libs.ok) {
    for (const lib of libs.libraries) {
      if (lib.mediaType && lib.mediaType !== 'book') continue;
      const params = new URLSearchParams({
        q,
        limit: String(Math.min(Math.max(maxResults, 4), 24)),
      });
      const r = await upstreamJson(
        absUrl(`/api/libraries/${encodeURIComponent(lib.id)}/search?${params}`),
        { headers: absHeaders() }
      );
      if (!r.ok || !r.data || typeof r.data !== 'object') continue;
      const data = r.data as {
        book?: Array<{ libraryItem?: AbsLibraryItem; matchKey?: string; matchText?: string }>;
        series?: Array<{
          series?: { name?: string };
          books?: AbsLibraryItem[];
          libraryItems?: AbsLibraryItem[];
        }>;
        authors?: Array<{ author?: { name?: string } }>;
      };
      for (const row of data.book || []) {
        const item = asLibraryItem(row.libraryItem);
        const fieldScore = item ? audiobookFieldSimilarity(q, itemMatchFields(item)) : 0;
        remember(item, Math.max(88, fieldScore), row.matchText || row.matchKey || null);
      }
      for (const row of data.series || []) {
        const seriesName = row.series?.name || null;
        const books = row.books || row.libraryItems || [];
        for (const book of books) {
          const item = asLibraryItem(book);
          const fieldScore = item ? audiobookFieldSimilarity(q, itemMatchFields(item)) : 0;
          const seriesScore = seriesName ? audiobookTitleSimilarity(q, seriesName) : 0;
          remember(item, Math.max(80, fieldScore, seriesScore), seriesName);
        }
      }
    }
  }

  const local = await matchAbsLibraryItem({
    title: q,
    album: q,
    durationSec: opts?.durationSec,
    artist: opts?.artist,
    deviceName: opts?.deviceName,
  });
  if (local) remember(local.item, local.score, null);

  const { items } = await buildAbsBookIndex();
  for (const item of items) {
    const score = audiobookFieldSimilarity(q, itemMatchFields(item));
    const authorScore = itemAuthor(item) ? audiobookTitleSimilarity(q, itemAuthor(item)) * 0.85 : 0;
    const narrator = itemNarrator(item);
    const narratorScore = narrator ? audiobookTitleSimilarity(q, narrator) * 0.7 : 0;
    const best = Math.max(score, authorScore, narratorScore);
    if (best >= 45) remember(item, best, null);
  }

  const artist = usableAudiobookArtist(opts?.artist, opts?.deviceName);
  const chapterHits = await matchLibraryBooksByChapter({
    books: absItemsToChapterScan(items),
    query: q,
    durationSec: opts?.durationSec,
    artist: artist || null,
  });
  for (const ch of chapterHits) {
    const item = items.find(
      (it) => parseAudibleAsin(it.media?.metadata?.asin || '') === ch.asin
    );
    if (item) remember(item, Math.max(ch.score, 80), ch.chapterTitle);
  }

  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, maxResults);
}

export type AbsShelfCandidate = {
  item: AbsLibraryItem;
  score: number;
  exact: boolean;
  matchedFrom: 'asin' | 'pick' | 'context';
};

/**
 * ASIN hits auto-bind. Very strong title/context fuzzy (≥95) also auto-binds —
 * Liberated Libation imports often lack ASIN but are clearly the same book.
 */
export function absShelfMatchIsExact(
  matchedFrom: AbsShelfCandidate['matchedFrom'],
  score?: number
): boolean {
  if (matchedFrom === 'asin') return true;
  if (typeof score === 'number' && score >= 95) return true;
  return false;
}

/**
 * When Identify/Correct picks an Audible/Open Library row that is not already
 * an ABS item, search the shelf with the pick *and* the original NP context.
 */
export async function findAbsShelfForSearchPick(opts: {
  pickTitle?: string | null;
  pickAuthor?: string | null;
  pickAsin?: string | null;
  contextTitle?: string | null;
  contextArtist?: string | null;
  contextAlbum?: string | null;
  contextDurationSec?: number | null;
  deviceName?: string | null;
}): Promise<AbsShelfCandidate | null> {
  const pickAsin = parseAudibleAsin(opts.pickAsin || '') || '';
  if (pickAsin) {
    const byAsin = await findAbsItemByAsin(pickAsin);
    if (byAsin) {
      return { item: byAsin, score: 100, exact: true, matchedFrom: 'asin' };
    }
  }

  const ranked: AbsShelfCandidate[] = [];
  const remember = (
    item: AbsLibraryItem | null,
    score: number,
    exact: boolean,
    matchedFrom: AbsShelfCandidate['matchedFrom']
  ) => {
    if (!item?.id || score < 50) return;
    const prev = ranked.find((r) => r.item.id === item.id);
    if (!prev) {
      ranked.push({
        item,
        score,
        exact: absShelfMatchIsExact(matchedFrom, score) && (exact || score >= 95),
        matchedFrom,
      });
      return;
    }
    if (score > prev.score) {
      prev.score = score;
      prev.exact =
        prev.exact || (absShelfMatchIsExact(matchedFrom, score) && (exact || score >= 95));
      prev.matchedFrom = matchedFrom;
    }
  };

  const pickHit = await matchAbsLibraryItem({
    title: opts.pickTitle,
    artist: opts.pickAuthor,
    album: opts.pickTitle,
    deviceName: opts.deviceName,
  });
  if (pickHit) remember(pickHit.item, pickHit.score, false, 'pick');

  const { items } = await buildAbsBookIndex();
  const pickQ = (opts.pickTitle || '').trim();
  if (pickQ && !isChapterLikeTitle(pickQ)) {
    for (const item of items) {
      let score = audiobookFieldSimilarity(pickQ, itemMatchFields(item));
      const author = itemAuthor(item);
      if (opts.pickAuthor && author) {
        const authorSim = audiobookTitleSimilarity(opts.pickAuthor, author);
        if (authorSim >= 70) score += 8;
      }
      remember(item, score, false, 'pick');
    }
  }

  const contextHit = await matchAbsLibraryItemWithChapters({
    title: opts.contextTitle,
    artist: opts.contextArtist,
    album: opts.contextAlbum,
    durationSec: opts.contextDurationSec,
    deviceName: opts.deviceName,
  });
  if (contextHit) remember(contextHit.item, contextHit.score, false, 'context');

  if (!ranked.length) return null;
  ranked.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    return b.score - a.score;
  });
  return ranked[0] || null;
}

/** Same-origin cover URL for NP / Correct art. */
export function absItemCoverApiPath(itemId: string, width = 480): string {
  const id = String(itemId || '').trim();
  if (!id) return '';
  return `/api/audiobookshelf/items/${encodeURIComponent(id)}/cover?width=${Math.max(80, Math.min(800, Math.round(width)))}`;
}

/** Pick the track covering currentTime and compute seek offset within that track. */
export function resolveTrackForPosition(
  tracks: AbsAudioTrack[],
  currentTimeSec: number
): { track: AbsAudioTrack; seekWithinTrack: number } | null {
  if (!tracks.length) return null;
  const t = Math.max(0, currentTimeSec || 0);
  const sorted = [...tracks].sort(
    (a, b) => (Number(a.startOffset) || 0) - (Number(b.startOffset) || 0)
  );
  for (let i = sorted.length - 1; i >= 0; i--) {
    const track = sorted[i]!;
    const start = Number(track.startOffset) || 0;
    if (t >= start) {
      return { track, seekWithinTrack: Math.max(0, t - start) };
    }
  }
  const first = sorted[0]!;
  return { track: first, seekWithinTrack: 0 };
}
