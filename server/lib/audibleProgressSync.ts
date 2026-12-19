/**
 * When official Audible is Now Playing on HA, store ASIN progress and catch ABS up
 * only when Audible is ahead of local ABS (never rewind ABS).
 */
import { config } from '../config.js';
import {
  estimatedHaPosition,
  isOfficialAudibleApp,
  resolveAudibleBookTime,
  shouldCatchAbsUpToAudible,
} from './audibleProgressLogic.js';
import { upsertAudibleProgress, isAudibleProgressDismissed } from './audibleProgressStore.js';
import {
  findAbsItemByAsin,
  getAbsLibraryItem,
  getAbsMediaProgress,
  itemAuthor,
  itemTitle,
  setAbsMediaProgress,
  invalidateAbsAsinIndex,
  matchAbsLibraryItem,
  matchAbsLibraryItemWithChapters,
} from './audiobookshelfClient.js';
import { getActiveAbsCast } from './absCastProgress.js';
import {
  getAudnexusBook,
  getAudnexusChapters,
  parseAudibleAsin,
} from './audnexusClient.js';
import {
  audiobookTitleOverlapScore,
  findPinnedAbsOverrideForAudibleCast,
} from './nowPlayingCorrections.js';
import { parseAudiobookChapter, isChapterLikeTitle } from './openLibraryClient.js';
import {
  loadAudibleLibraryBooks,
  matchAudibleLibraryBookWithChapters,
} from './audibleLibraryMatch.js';
import { looksLikeAudiobookCast, looksLikeBluetoothAudiobookCast } from './audiobookCastHeuristics.js';
import {
  fetchHaPlayerStates,
  haAttrNum,
  haAttrText as attrText,
  pickHaNowPlaying,
  readHaMediaAllowlist,
  type HaPlayerState,
} from './haMediaPlayers.js';

const ACTIVE_MS = 12_000;
const IDLE_MS = 45_000;

function attrNum(v: unknown): number | null {
  return haAttrNum(v, { allowZero: true });
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let stopped = false;

function log(...args: unknown[]) {
  console.log('[audible-progress-sync]', ...args);
}

function isCandidate(st: HaPlayerState): boolean {
  if (!st.entity_id.startsWith('media_player.')) return false;
  if (st.state === 'unavailable' || st.state === 'unknown' || st.state === 'off') return false;
  if (st.state === 'idle' || st.state === 'standby') return false;
  if (!(st.state === 'playing' || st.state === 'paused' || st.state === 'on')) return false;
  const a = st.attributes || {};
  const app = attrText(a.app_name) || attrText(a.app_id) || attrText(a.source);
  if (isOfficialAudibleApp(app, attrText(a.app_id))) return true;
  return looksLikeAudiobookCast({
    appName: app,
    contentType: attrText(a.media_content_type),
    mediaContentId: attrText(a.media_content_id),
    title: attrText(a.media_title),
    artist: attrText(a.media_artist) || attrText(a.media_album_artist),
    album: attrText(a.media_album_name) || attrText(a.media_series_title),
    durationSec: attrNum(a.media_duration),
    deviceName: attrText(a.friendly_name) || st.entity_id,
  });
}

function pickAudibleNowPlaying(states: HaPlayerState[], allowlist: string[]): HaPlayerState | null {
  return pickHaNowPlaying(states, allowlist, isCandidate, 'audible');
}

async function fetchHaStates(): Promise<HaPlayerState[]> {
  return fetchHaPlayerStates();
}

/** Prefer ASIN index; fall back to title/author/duration fuzzy match on the shelf. */
export async function resolveAbsItemForAudible(opts: {
  asin?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
}): Promise<{ item: NonNullable<Awaited<ReturnType<typeof findAbsItemByAsin>>>; via: 'asin' | 'fuzzy'; score: number } | null> {
  const asin = parseAudibleAsin(opts.asin) || String(opts.asin || '').trim().toUpperCase();
  if (asin) {
    const byAsin = await findAbsItemByAsin(asin);
    if (byAsin) return { item: byAsin, via: 'asin', score: 100 };
  }
  const fuzzy = await matchAbsLibraryItem({
    title: opts.title,
    artist: opts.artist,
    album: opts.album,
    durationSec: opts.durationSec,
  });
  // Slightly stricter than library search floor — wrong catch-up rewrites shelf progress.
  if (fuzzy && fuzzy.score >= 80) {
    return { item: fuzzy.item, via: 'fuzzy', score: fuzzy.score };
  }
  return null;
}

type AbsAudibleHit = {
  item: NonNullable<Awaited<ReturnType<typeof findAbsItemByAsin>>>;
  via: 'asin' | 'fuzzy' | 'override';
  score: number;
};

/**
 * When NP matches an Audible book that is not on the ABS shelf, store progress
 * so it appears under Continue from Audible (download to apply).
 */
export async function noteUndownloadedAudibleProgress(opts: {
  appName?: string | null;
  appId?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  mediaContentId?: string | null;
  durationSec?: number | null;
  positionSec?: number | null;
  audibleAsin?: string | null;
  absItemId?: string | null;
  bookTitle?: string | null;
  bookAuthor?: string | null;
  coverUrl?: string | null;
  bookDurationSec?: number | null;
  entityId?: string | null;
  deviceName?: string | null;
}): Promise<boolean> {
  if (opts.absItemId) return false;
  const official = isOfficialAudibleApp(opts.appName, opts.appId);
  const btLike = looksLikeBluetoothAudiobookCast({
    appName: opts.appName,
    contentType: null,
    mediaContentId: opts.mediaContentId,
    title: opts.title,
    artist: opts.artist,
    album: opts.album,
    durationSec: opts.durationSec,
    deviceName: opts.deviceName,
  });
  const hasMetaAsin = Boolean(
    parseAudibleAsin(opts.audibleAsin || '') || parseAudibleAsin(opts.mediaContentId)
  );
  // Official Audible, BT speaker book casts, or NP meta that already resolved an ASIN.
  if (!official && !btLike && !hasMetaAsin) return false;
  let asin = parseAudibleAsin(opts.audibleAsin || '') || parseAudibleAsin(opts.mediaContentId);
  let titleHint = opts.bookTitle || opts.album || opts.title || '';
  let authorHint = opts.bookAuthor || opts.artist || '';
  let coverUrl = opts.coverUrl || null;
  let bookDur =
    (typeof opts.bookDurationSec === 'number' && opts.bookDurationSec > 0
      ? opts.bookDurationSec
      : null) ||
    (typeof opts.durationSec === 'number' && opts.durationSec > 0 ? opts.durationSec : null);
  if (!asin) {
    try {
      const library = await loadAudibleLibraryBooks();
      const hit = await matchAudibleLibraryBookWithChapters(library, {
        title: opts.title,
        artist: opts.artist,
        album: opts.album,
        durationSec: opts.durationSec,
        deviceName: opts.deviceName,
      });
      if (hit && hit.score >= 80) {
        asin = hit.book.asin;
        titleHint = hit.book.title || titleHint;
        authorHint = hit.book.author || authorHint;
        coverUrl = hit.book.coverUrl || coverUrl;
        if (hit.book.lengthInMinutes) bookDur = hit.book.lengthInMinutes * 60;
      }
    } catch {
      /* library optional — ASIN from NP meta is enough */
    }
  }
  if (!asin || isAudibleProgressDismissed(asin)) return false;
  const bookTime = resolveAudibleBookTime({
    withinTrackSec: Math.max(0, Number(opts.positionSec) || 0),
    mediaDurationSec: opts.durationSec,
    chapterNumber: parseAudiobookChapter(opts.title),
    chapters: [],
    bookDurationSec: bookDur,
  });
  if (bookTime == null || bookTime <= 0) return false;
  upsertAudibleProgress({
    asin,
    title: titleHint,
    author: authorHint,
    coverUrl,
    currentTimeSec: bookTime,
    durationSec: bookDur,
    sourceEntityId: opts.entityId,
  });
  return true;
}

export async function applyAudibleProgressToAbsItem(opts: {
  asin: string;
  itemId: string;
  currentTimeSec: number;
  durationSec?: number | null;
}): Promise<{ ok: boolean; applied: boolean; error?: string }> {
  const audibleTime = Math.max(0, opts.currentTimeSec);
  if (audibleTime <= 0) return { ok: true, applied: false };

  const cast = getActiveAbsCast();
  if (cast && cast.itemId === opts.itemId) {
    return { ok: true, applied: false, error: 'active_abs_cast' };
  }

  const prog = await getAbsMediaProgress(opts.itemId);
  if (!prog.ok) return { ok: false, applied: false, error: prog.error };
  const absTime = prog.progress?.currentTime ?? 0;
  if (!shouldCatchAbsUpToAudible(audibleTime, absTime)) {
    return { ok: true, applied: false };
  }

  const duration =
    opts.durationSec ||
    prog.progress?.duration ||
    null;
  const r = await setAbsMediaProgress(opts.itemId, {
    currentTime: audibleTime,
    duration,
  });
  if (!r.ok) return { ok: false, applied: false, error: r.error };
  return { ok: true, applied: true };
}

export async function runAudibleProgressSyncTick(): Promise<{
  synced: boolean;
  reason?: string;
}> {
  if (!config.ha.token) return { synced: false, reason: 'ha_unconfigured' };

  const states = await fetchHaStates();
  const np = pickAudibleNowPlaying(states, readHaMediaAllowlist());
  if (!np) return { synced: false, reason: 'no_audible_now_playing' };

  const a = np.attributes || {};
  const appName = attrText(a.app_name) || attrText(a.app_id) || null;
  const contentId = attrText(a.media_content_id);
  const title = attrText(a.media_title);
  const artist = attrText(a.media_artist) || attrText(a.media_album_artist);
  const album = attrText(a.media_album_name) || attrText(a.media_series_title);
  const mediaPos = attrNum(a.media_position);
  const mediaDur = attrNum(a.media_duration);
  const deviceName = attrText(a.friendly_name) || np.entity_id;
  const contentType = attrText(a.media_content_type);
  const official = isOfficialAudibleApp(appName, attrText(a.app_id));
  const btLike = looksLikeBluetoothAudiobookCast({
    appName,
    contentType,
    mediaContentId: contentId,
    title,
    artist,
    album,
    durationSec: mediaDur,
    deviceName,
  });
  if (!official && !btLike && !looksLikeAudiobookCast({
    appName,
    contentType,
    mediaContentId: contentId,
    title,
    artist,
    album,
    durationSec: mediaDur,
    deviceName,
  })) {
    return { synced: false, reason: 'not_audiobook_cast' };
  }

  const withinTrack = estimatedHaPosition({
    mediaPosition: mediaPos,
    mediaPositionUpdatedAt: attrText(a.media_position_updated_at) || null,
    playing: np.state === 'playing',
  });

  let asin = parseAudibleAsin(contentId);
  let titleHint = album || title;
  let authorHint = artist;
  let coverUrl: string | null = null;
  let bookDurationSec: number | null = null;

  const pin = findPinnedAbsOverrideForAudibleCast({
    title,
    seriesTitle: album,
    contentType,
    appName,
    mediaContentId: contentId,
    artist,
    album,
    durationSec: mediaDur,
    deviceName,
    entityId: np.entity_id,
  });
  if (!asin && pin?.audibleAsin) asin = parseAudibleAsin(pin.audibleAsin) || pin.audibleAsin;

  const library = await loadAudibleLibraryBooks();
  if (!asin) {
    const hit = await matchAudibleLibraryBookWithChapters(library, {
      title,
      artist,
      album,
      durationSec: mediaDur,
      deviceName,
    });
    if (hit && hit.score >= 80) {
      asin = hit.book.asin;
      titleHint = hit.book.title || titleHint;
      authorHint = hit.book.author || authorHint;
      coverUrl = hit.book.coverUrl || null;
      if (hit.book.lengthInMinutes) bookDurationSec = hit.book.lengthInMinutes * 60;
    }
  } else {
    const libHit = library.find((b) => b.asin === asin);
    if (libHit) {
      titleHint = libHit.title || titleHint;
      authorHint = libHit.author || authorHint;
      coverUrl = libHit.coverUrl || null;
      if (libHit.lengthInMinutes) bookDurationSec = libHit.lengthInMinutes * 60;
    }
  }

  // Prefer Correct pin.absItemId before ASIN-required gates so Liberated /
  // ASIN-less shelf binds still sync when the live bt: fingerprint drifts.
  let absHit: AbsAudibleHit | null = pin?.absItemId
    ? await (async () => {
        const item = await getAbsLibraryItem(pin.absItemId!);
        return item ? { item, via: 'override' as const, score: 100 } : null;
      })()
    : null;

  if (!absHit && !asin) {
    const chapterAware = await matchAbsLibraryItemWithChapters({
      title,
      artist,
      album,
      durationSec: mediaDur,
      deviceName,
    });
    if (chapterAware && chapterAware.score >= 80) {
      absHit = {
        item: chapterAware.item,
        via: 'fuzzy',
        score: chapterAware.score,
      };
    }
  }

  if (absHit) {
    const shelfAsin = parseAudibleAsin(absHit.item.media?.metadata?.asin || '');
    if (!asin && shelfAsin) asin = shelfAsin;
    titleHint = itemTitle(absHit.item) || titleHint;
    authorHint = itemAuthor(absHit.item) || authorHint;
    if (
      typeof absHit.item.media?.duration === 'number' &&
      absHit.item.media.duration > 0
    ) {
      // Prefer ABS runtime for pinned Liberated items (Audnexus may be absent).
      if (!bookDurationSec || pin?.absItemId) {
        bookDurationSec = absHit.item.media.duration;
      }
    }
  }

  if (!asin && !absHit) return { synced: false, reason: 'unmatched_asin' };

  if (asin) {
    const audnexus = await getAudnexusBook(asin);
    if (audnexus) {
      titleHint = audnexus.title || titleHint;
      authorHint = audnexus.author || authorHint;
      coverUrl = audnexus.coverUrl || coverUrl;
      if (audnexus.runtimeLengthSec) bookDurationSec = audnexus.runtimeLengthSec;
    }
  }

  const chapterNumber = parseAudiobookChapter(title);
  let chapters = null as Awaited<ReturnType<typeof getAudnexusChapters>> | null;
  if (asin && (chapterNumber != null || isChapterLikeTitle(title))) {
    chapters = await getAudnexusChapters(asin);
  }

  const absBookTitle = absHit ? itemTitle(absHit.item) : '';
  const liveBookLabel = (album || title || '').trim();
  // Book-title casts (not chapter-numbered) with a bound ABS item: treat HA
  // playhead as book-absolute using ABS duration even when track duration is short
  // and Audnexus chapters are unavailable (Liberated / ASIN-less).
  const bookTitleCast =
    Boolean(absHit) &&
    chapterNumber == null &&
    !isChapterLikeTitle(title) &&
    Math.max(
      audiobookTitleOverlapScore(title, absBookTitle),
      audiobookTitleOverlapScore(liveBookLabel, absBookTitle),
      audiobookTitleOverlapScore(pin?.title, absBookTitle)
    ) >= 80;

  let effectiveChapterNumber = chapterNumber;
  let effectiveChapters = chapters;
  let effectiveMediaDur = mediaDur;
  let effectiveBookDur =
    bookDurationSec || (mediaDur != null && mediaDur >= 3 * 3600 ? mediaDur : null);

  if (bookTitleCast && effectiveBookDur && effectiveBookDur > 0) {
    effectiveChapterNumber = null;
    effectiveChapters = [];
    if (
      mediaDur != null &&
      mediaDur > 0 &&
      mediaDur < effectiveBookDur * 0.5
    ) {
      // Short track duration vs full book — align duration cue so resolve stays absolute.
      effectiveMediaDur = effectiveBookDur;
    }
  }

  const bookTime = resolveAudibleBookTime({
    withinTrackSec: withinTrack,
    mediaDurationSec: effectiveMediaDur,
    chapterNumber: effectiveChapterNumber,
    chapters: effectiveChapters,
    bookDurationSec: effectiveBookDur,
  });
  if (bookTime == null || bookTime <= 0) {
    return { synced: false, reason: 'untrusted_position' };
  }

  if (asin && !isAudibleProgressDismissed(asin)) {
    upsertAudibleProgress({
      asin,
      title: titleHint,
      author: authorHint,
      coverUrl,
      currentTimeSec: bookTime,
      durationSec: bookDurationSec,
      sourceEntityId: np.entity_id,
    });
  }

  if (!absHit && asin) {
    absHit = await resolveAbsItemForAudible({
      asin,
      title: titleHint,
      artist: authorHint,
      album: titleHint,
      durationSec: bookDurationSec || mediaDur,
    });
  }
  if (!absHit) {
    return { synced: Boolean(asin), reason: asin ? 'stored_undownloaded' : 'no_abs_match' };
  }

  const absItem = absHit.item;
  const duration =
    bookDurationSec ||
    (typeof absItem.media?.duration === 'number' ? absItem.media.duration : null);

  const applied = await applyAudibleProgressToAbsItem({
    asin: asin || absItem.id,
    itemId: absItem.id,
    currentTimeSec: bookTime,
    durationSec: duration,
  });

  if (applied.applied) {
    log(
      `caught up ABS ${absItem.id} via ${absHit.via} (${itemTitle(absItem)} / ${itemAuthor(absItem)}) → ${bookTime.toFixed(0)}s`
    );
  }

  return {
    synced: true,
    reason: applied.applied
      ? absHit.via === 'fuzzy'
        ? 'abs_caught_up_fuzzy'
        : absHit.via === 'override'
          ? 'abs_caught_up_pinned'
          : 'abs_caught_up'
      : applied.error || 'stored_abs_ahead_or_equal',
  };
}

async function tick() {
  if (stopped || running) {
    scheduleNext(IDLE_MS);
    return;
  }
  running = true;
  let next = IDLE_MS;
  try {
    const r = await runAudibleProgressSyncTick();
    next = r.synced ? ACTIVE_MS : IDLE_MS;
  } catch (err) {
    log('tick error', err instanceof Error ? err.message : err);
    next = IDLE_MS;
  } finally {
    running = false;
    scheduleNext(next);
  }
}

function scheduleNext(ms: number) {
  if (stopped) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void tick();
  }, ms);
  timer.unref?.();
}

/** Run a sync tick soon after the user pins an ABS book from Identify. */
export function requestAudibleProgressSyncSoon() {
  if (stopped) return;
  scheduleNext(250);
}

export function startAudibleProgressSync() {
  stopped = false;
  scheduleNext(8000);
}

export function stopAudibleProgressSync() {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

/** After liberate: apply stored Audible progress to newly imported ABS items. */
export async function applyStoredAudibleProgressForAsins(
  asins: string[]
): Promise<{ applied: Array<{ asin: string; itemId: string; currentTimeSec: number }> }> {
  const { getAudibleProgress, markAudibleProgressApplied, clearAudibleProgress } =
    await import('./audibleProgressStore.js');
  invalidateAbsAsinIndex();
  const applied: Array<{ asin: string; itemId: string; currentTimeSec: number }> = [];
  for (const raw of asins) {
    const asin = parseAudibleAsin(raw);
    if (!asin) continue;
    const entry = getAudibleProgress(asin);
    if (!entry || entry.currentTimeSec <= 0) continue;
    const absHit = await resolveAbsItemForAudible({
      asin,
      title: entry.title,
      artist: entry.author,
      album: entry.title,
      durationSec: entry.durationSec,
    });
    if (!absHit) continue;
    const r = await applyAudibleProgressToAbsItem({
      asin,
      itemId: absHit.item.id,
      currentTimeSec: entry.currentTimeSec,
      durationSec: entry.durationSec,
    });
    if (r.applied || (r.ok && !r.error)) {
      // Clear from Continue-from-Audible once the book exists in ABS
      // (even if ABS was already ahead — UI should not keep it in that section).
      markAudibleProgressApplied(asin);
      clearAudibleProgress(asin);
      if (r.applied) {
        applied.push({ asin, itemId: absHit.item.id, currentTimeSec: entry.currentTimeSec });
      }
    }
  }
  return { applied };
}
