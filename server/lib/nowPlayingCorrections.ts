import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { publishLocalChange } from './dataSync.js';
import { parseAudibleAsin } from './audnexusClient.js';
import { isChapterLikeTitle } from './audiobookChapter.js';
import { audiobookBookFingerprint, audiobookOverrideMatchesFingerprint } from './audiobookIdentity.js';
import { looksLikeBluetoothAudiobookCast } from './audiobookCastHeuristics.js';
import { canonicalizeAppKey } from './nowPlayingHistory.js';
import { youtubeHqThumbUrl } from './youtubeClient.js';
import { bumpNpChromeRevision } from './nowPlayingChromeSync.js';

const CORRECTIONS_PATH = `${DATA_DIR}/now-playing-corrections.json`;
/** Test-only path override so pin rediscovery tests never touch live user data. */
let correctionsPathForTests: string | null = null;

export function __setCorrectionsPathForTests(path: string | null) {
  correctionsPathForTests = path;
}

function correctionsFilePath(): string {
  return correctionsPathForTests || CORRECTIONS_PATH;
}

export type CorrectionKind = 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music';

export type Dismissal = {
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  type: CorrectionKind;
  at: string;
  title?: string;
};

export type Override = {
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  type: CorrectionKind;
  at: string;
  title?: string;
  /** Cover from Correct search hit — kept when OL/Audnexus lack art. */
  posterUrl?: string;
  /** Manual season/episode when cast metadata is missing or wrong. */
  seasonNumber?: number;
  episodeNumber?: number;
  /** Last stuck native episode fingerprint — used to detect episode changes. */
  contentFingerprint?: string;
  mediaContentId?: string;
};

export type CorrectionStore = {
  /** Cast key → dismissed matches (wrong enrichments). */
  dismissals: Record<string, Dismissal[]>;
  /** Cast key → user-chosen match. */
  overrides: Record<string, Override>;
};

function emptyStore(): CorrectionStore {
  return { dismissals: {}, overrides: {} };
}

/** Cast chapter titles like "33" / "Chapter 12" / "9: The Delegation". */
function looksLikeChapterTitle(raw?: string | null): boolean {
  return isChapterLikeTitle(raw);
}

export function castCorrectionKey(input: {
  title?: string | null;
  seriesTitle?: string | null;
  contentType?: string | null;
  appName?: string | null;
  mediaContentId?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
  entityId?: string | null;
  /** Native app presence generation — isolates sticky overrides across NP gaps. */
  presenceGeneration?: number | null;
}): string {
  // Audible ASIN is stable across chapters — prefer it over "33"|audible|music.
  const asin = parseAudibleAsin(input.mediaContentId);
  if (asin) return `asin:${asin}`;

  const appRaw = (input.appName || '').trim().toLowerCase();
  const app = canonicalizeAppKey(input.appName) || appRaw;
  const ct = (input.contentType || '').trim().toLowerCase();
  const series = (input.seriesTitle || '').trim().toLowerCase();
  const title = (input.title || '').trim().toLowerCase();
  const artist = (input.artist || '').trim().toLowerCase();
  const album = (input.album || '').trim().toLowerCase();
  const audible =
    app.includes('audible') ||
    app.includes('audiobookshelf') ||
    ct.includes('audiobook') ||
    appRaw.includes('audible') ||
    appRaw.includes('audiobookshelf');

  // Bluetooth speaker casts: pin to HA-visible book signal so Correct never overlaps.
  if (
    !audible &&
    looksLikeBluetoothAudiobookCast({
      appName: input.appName,
      contentType: input.contentType,
      mediaContentId: input.mediaContentId,
      title: input.title,
      artist: input.artist,
      album: input.album || input.seriesTitle,
      durationSec: input.durationSec,
      deviceName: input.deviceName,
    })
  ) {
    const fp = audiobookBookFingerprint({
      mediaContentId: input.mediaContentId,
      title: input.title,
      album: input.album || input.seriesTitle,
      seriesTitle: input.seriesTitle,
      artist: input.artist,
      durationSec: input.durationSec,
    });
    const entity = (input.entityId || '').trim().toLowerCase() || 'speaker';
    if (fp && fp !== 'unknown') return `bt:${entity}|${fp}`;
  }

  let key: string;
  if (audible) {
    // Book album title is stable across chapters; never key on chapter media_title.
    if (album && !looksLikeChapterTitle(album)) {
      key = [`album:${album}`, app, 'audible'].filter(Boolean).join('|');
    } else if (artist) {
      key = [`artist:${artist}`, app, 'audible'].filter(Boolean).join('|');
    } else if (looksLikeChapterTitle(title) || !title) {
      key = ['audiobook', app, ct].filter(Boolean).join('|') || 'unknown';
    } else {
      // Non-chapter title (e.g. book name as media_title) — use it as the book key.
      key = [`book:${title}`, app, 'audible'].filter(Boolean).join('|');
    }
  } else {
    const gen = input.presenceGeneration;
    // Presence-scoped session: ignore cast title/contentType so Correct sticks when
    // HA later fills episode titles, app-label placeholders, or content_type mid-play.
    if (gen && gen > 0 && app) {
      key = app;
    } else {
      const primary = series || (looksLikeChapterTitle(title) ? artist : title) || title;
      key = [primary, app, ct].filter(Boolean).join('|') || 'unknown';
    }
  }

  const gen = input.presenceGeneration;
  if (gen && gen > 0 && !key.includes('|audible') && !key.startsWith('asin:') && !key.startsWith('bt:')) {
    return `${key}|pres:${gen}`;
  }
  return key;
}

/** Per-user correction namespace; falls back to legacy global keys on read. */
export function scopedCorrectionKey(username: string | null | undefined, key: string): string {
  const u = (username || '').trim().toLowerCase();
  if (!u) return key;
  return `u:${u}:${key}`;
}

function resolveOverrideKey(store: CorrectionStore, key: string, username?: string | null): string {
  const scoped = scopedCorrectionKey(username, key);
  if (scoped !== key && store.overrides[scoped]) return scoped;
  return key;
}

function resolveDismissalKey(store: CorrectionStore, key: string, username?: string | null): string {
  const scoped = scopedCorrectionKey(username, key);
  if (scoped !== key && store.dismissals[scoped]) return scoped;
  return key;
}

function dismissalKey(d: {
  type: CorrectionKind;
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
}): string {
  if (d.type === 'youtube' && d.youtubeVideoId) return `youtube:${d.youtubeVideoId}`;
  if (d.type === 'audiobook' && d.audibleAsin) return `asin:${d.audibleAsin}`;
  if (d.type === 'audiobook' && d.absItemId) return `abs:${d.absItemId}`;
  if (d.type === 'audiobook' && d.openLibraryKey) return `audiobook:${d.openLibraryKey}`;
  if (d.type === 'music' && d.musicBrainzId) return `musicbrainz:${d.musicBrainzId}`;
  if ((d.type === 'tv' || d.type === 'movie') && d.tmdbId) return `${d.type}:${d.tmdbId}`;
  return `${d.type}:unknown`;
}

export function loadCorrections(): CorrectionStore {
  try {
    const filePath = correctionsFilePath();
    if (!fs.existsSync(filePath)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CorrectionStore>;
    return {
      dismissals: raw.dismissals && typeof raw.dismissals === 'object' ? raw.dismissals : {},
      overrides: raw.overrides && typeof raw.overrides === 'object' ? raw.overrides : {},
    };
  } catch {
    return emptyStore();
  }
}

function saveCorrections(store: CorrectionStore) {
  const filePath = correctionsFilePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, JSON.stringify(store, null, 2));
  publishLocalChange('corrections');
  bumpNpChromeRevision();
}

/**
 * When chapter titles used to key corrections, look up a sticky Audible-session
 * override ONLY if it still refers to the same book (ASIN / fingerprint).
 * Never return “most recent audiobook override” — that glued Sandworm onto later books.
 */
function findAudibleOverrideFallback(
  store: CorrectionStore,
  key: string,
  username?: string | null,
  bookFingerprint?: string | null
): Override | null {
  const lower = key.toLowerCase();
  const audibleish =
    lower.includes('audible') ||
    lower.startsWith('audiobook|') ||
    lower.startsWith('album:') ||
    lower.startsWith('artist:') ||
    lower.startsWith('book:') ||
    lower.startsWith('asin:');
  if (!audibleish) return null;
  const fp = (bookFingerprint || '').trim();
  if (!fp || fp === 'unknown') return null;

  const u = (username || '').trim().toLowerCase();
  const prefix = u ? `u:${u}:` : '';
  let best: Override | null = null;
  let bestAt = '';
  for (const [k, ov] of Object.entries(store.overrides)) {
    if (ov.type !== 'audiobook') continue;
    if (prefix) {
      if (!k.startsWith(prefix)) continue;
    } else if (k.startsWith('u:')) {
      continue;
    }
    if (!audiobookOverrideMatchesFingerprint(ov, fp)) continue;
    const at = ov.at || '';
    if (!best || at > bestAt) {
      best = ov;
      bestAt = at;
    }
  }
  return best;
}

/** True when a presence-scoped Identify/Correct override exists for this native app. */
export function hasNativeSessionOverride(input: {
  appName?: string | null;
  presenceGeneration?: number | null;
  username?: string | null;
}): boolean {
  const app = canonicalizeAppKey(input.appName);
  if (!app) return false;
  const gen =
    input.presenceGeneration && input.presenceGeneration > 0
      ? input.presenceGeneration
      : null;
  if (gen) {
    const key = castCorrectionKey({
      appName: input.appName,
      presenceGeneration: gen,
    });
    return Boolean(getOverride(key, input.username));
  }
  const store = loadCorrections();
  const needle = `${app}|pres:`;
  return Object.keys(store.overrides).some((k) => k.includes(needle));
}

export function getOverride(
  key: string,
  username?: string | null,
  opts?: { bookFingerprint?: string | null }
): Override | null {
  const store = loadCorrections();
  const resolved = resolveOverrideKey(store, key, username);
  const direct = store.overrides[resolved] || null;
  const fp = (opts?.bookFingerprint || '').trim();

  if (direct) {
    if (direct.type !== 'audiobook' || !fp) return direct;
    if (audiobookOverrideMatchesFingerprint(direct, fp)) return direct;
    // Book changed under a session key — ignore sticky override.
  }
  return findAudibleOverrideFallback(store, key, username, fp || null);
}

function bareCorrectionKey(k: string): string {
  if (!k.startsWith('u:')) return k;
  const second = k.indexOf(':', 2);
  return second >= 0 ? k.slice(second + 1) : k;
}

/** Loose title token overlap (0–100) — avoids importing the heavy NP meta module. */
export function audiobookTitleOverlapScore(a?: string | null, b?: string | null): number {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const qa = norm(a || '');
  const qb = norm(b || '');
  if (!qa || !qb) return 0;
  if (qa === qb) return 100;
  if (qa.includes(qb) || qb.includes(qa)) return 90;
  const ta = new Set(qa.split(' ').filter((t) => t.length > 1));
  const tb = new Set(qb.split(' ').filter((t) => t.length > 1));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  return Math.round((200 * inter) / (ta.size + tb.size));
}

function overrideTitleMatchesCast(
  ov: Override,
  input: {
    title?: string | null;
    album?: string | null;
    seriesTitle?: string | null;
    artist?: string | null;
  }
): boolean {
  const liveBook =
    (input.album || input.seriesTitle || '').trim() ||
    (input.title || '').trim();
  const liveTitle = (input.title || '').trim();
  const ovTitle = (ov.title || '').trim();
  if (!ovTitle) return false;
  const againstBook = audiobookTitleOverlapScore(ovTitle, liveBook);
  const againstTitle = audiobookTitleOverlapScore(ovTitle, liveTitle);
  return Math.max(againstBook, againstTitle) >= 80;
}

/** Progress sync has no logged-in user — find a pinned ABS item for this Audible cast. */
export function findPinnedAbsOverrideForAudibleCast(input: {
  title?: string | null;
  seriesTitle?: string | null;
  contentType?: string | null;
  appName?: string | null;
  mediaContentId?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
  entityId?: string | null;
}): Override | null {
  const key = castCorrectionKey(input);
  const fp = audiobookBookFingerprint(input);
  const entity = (input.entityId || '').trim().toLowerCase();
  const store = loadCorrections();
  let best: Override | null = null;
  let bestAt = '';
  let bestRank = -1;
  for (const [k, ov] of Object.entries(store.overrides)) {
    if (ov.type !== 'audiobook' || !ov.absItemId) continue;
    const bare = bareCorrectionKey(k);
    const sessionHit = bare === key;
    const asinHit =
      Boolean(ov.audibleAsin) &&
      (bare === `asin:${parseAudibleAsin(ov.audibleAsin) || ov.audibleAsin}` ||
        bare === `asin:${ov.audibleAsin}`);
    // Correct dual-writes abs:{id} — rediscover when bt: session key drifts.
    const absKeyHit = bare === `abs:${ov.absItemId}`;
    const titleOk = overrideTitleMatchesCast(ov, input);
    // abs: keys have fingerprint abs:{id}; require title/artist still match the live cast
    // so a Correct for book A is not reused for book B on the same speaker.
    const absDualHit = absKeyHit && (titleOk || !fp || fp === 'unknown' || fp.startsWith('abs:'));
    const entityScoped =
      Boolean(entity) && bare.startsWith(`bt:${entity}|`) && titleOk;
    const titleFallback = !sessionHit && !asinHit && !absDualHit && !entityScoped && titleOk;
    if (!sessionHit && !asinHit && !absDualHit && !entityScoped && !titleFallback) continue;
    if (fp && fp !== 'unknown' && !audiobookOverrideMatchesFingerprint(ov, fp)) {
      // Session/ASIN miss with drifted duration: allow abs:/entity/title when titles still match.
      if (!(absDualHit || entityScoped || titleFallback) || !titleOk) continue;
    }
    // Prefer exact session, then ASIN, then abs dual-write, then entity/title.
    const rank = sessionHit ? 4 : asinHit ? 3 : absDualHit ? 2 : 1;
    const at = ov.at || '';
    if (rank > bestRank || (rank === bestRank && at > bestAt)) {
      best = ov;
      bestAt = at;
      bestRank = rank;
    }
  }
  return best;
}

export function getDismissedIds(key: string, username?: string | null): Set<string> {
  const store = loadCorrections();
  const resolved = resolveDismissalKey(store, key, username);
  const list = store.dismissals[resolved] || [];
  return new Set(list.map((d) => dismissalKey(d)));
}

export function dismissMatch(
  key: string,
  input: {
    tmdbId?: number;
    youtubeVideoId?: string;
    openLibraryKey?: string;
    audibleAsin?: string;
    absItemId?: string;
    musicBrainzId?: string;
    type: CorrectionKind;
    title?: string;
  },
  username?: string | null
): CorrectionStore {
  const store = loadCorrections();
  const writeKey = scopedCorrectionKey(username, key);
  const list = store.dismissals[writeKey] || [];
  const id = dismissalKey(input);
  if (!list.some((d) => dismissalKey(d) === id)) {
    list.push({
      tmdbId: input.tmdbId,
      youtubeVideoId: input.youtubeVideoId,
      openLibraryKey: input.openLibraryKey,
      audibleAsin: input.audibleAsin,
      absItemId: input.absItemId,
      musicBrainzId: input.musicBrainzId,
      type: input.type,
      title: input.title,
      at: new Date().toISOString(),
    });
  }
  const MAX_DISMISSALS_PER_KEY = 20;
  store.dismissals[writeKey] =
    list.length > MAX_DISMISSALS_PER_KEY ? list.slice(-MAX_DISMISSALS_PER_KEY) : list;
  // Clearing a wrong auto-match should also drop any override for this cast key.
  delete store.overrides[writeKey];
  saveCorrections(store);
  return store;
}

export function setOverride(
  key: string,
  input: {
    tmdbId?: number;
    youtubeVideoId?: string;
    openLibraryKey?: string;
    audibleAsin?: string;
    absItemId?: string;
    musicBrainzId?: string;
    type: CorrectionKind;
    title?: string;
    posterUrl?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    contentFingerprint?: string | null;
    mediaContentId?: string | null;
  },
  username?: string | null
): CorrectionStore {
  const store = loadCorrections();
  const writeKey = scopedCorrectionKey(username, key);
  const prev = store.overrides[writeKey] || store.overrides[key];

  if (input.type === 'youtube') {
    const vid = (input.youtubeVideoId || '').trim();
    if (!vid) throw new Error('youtubeVideoId required');
    const poster =
      typeof input.posterUrl === 'string' && input.posterUrl.trim()
        ? input.posterUrl.trim()
        : youtubeHqThumbUrl(vid);
    store.overrides[writeKey] = {
      type: 'youtube',
      youtubeVideoId: vid,
      title: input.title,
      posterUrl: poster,
      at: new Date().toISOString(),
    };
    delete store.dismissals[writeKey];
    saveCorrections(store);
    return store;
  }

  if (input.type === 'music') {
    const mbid = (input.musicBrainzId || '').trim();
    if (!mbid) throw new Error('musicBrainzId required');
    const poster =
      typeof input.posterUrl === 'string' && input.posterUrl.trim()
        ? input.posterUrl.trim()
        : undefined;
    store.overrides[writeKey] = {
      type: 'music',
      musicBrainzId: mbid,
      ...(poster ? { posterUrl: poster } : {}),
      title: input.title,
      at: new Date().toISOString(),
      ...(input.mediaContentId
        ? { mediaContentId: String(input.mediaContentId).trim() || undefined }
        : {}),
      contentFingerprint: `musicbrainz:${mbid}`,
    };
    delete store.dismissals[writeKey];
    saveCorrections(store);
    return store;
  }

  if (input.type === 'audiobook') {
    const asin = parseAudibleAsin(input.audibleAsin) || '';
    const olKey = (input.openLibraryKey || '').trim();
    const absItemId = (input.absItemId || '').trim();
    if (!asin && !olKey && !absItemId) throw new Error('audibleAsin, openLibraryKey, or absItemId required');
    const poster =
      typeof input.posterUrl === 'string' && input.posterUrl.trim()
        ? input.posterUrl.trim()
        : undefined;
    const fingerprint =
      input.contentFingerprint != null
        ? String(input.contentFingerprint).trim() || undefined
        : absItemId
          ? `abs:${absItemId}`
          : asin
            ? `asin:${asin}`
            : audiobookBookFingerprint({
                mediaContentId: input.mediaContentId,
                title: input.title,
              }) || undefined;
    const mediaContentId =
      input.mediaContentId != null
        ? String(input.mediaContentId).trim() || undefined
        : asin || undefined;
    const entry: Override = {
      type: 'audiobook',
      ...(asin ? { audibleAsin: asin } : {}),
      ...(olKey ? { openLibraryKey: olKey } : {}),
      ...(absItemId ? { absItemId } : {}),
      ...(poster ? { posterUrl: poster } : {}),
      ...(fingerprint ? { contentFingerprint: fingerprint } : {}),
      ...(mediaContentId ? { mediaContentId } : {}),
      title: input.title,
      at: new Date().toISOString(),
    };
    store.overrides[writeKey] = entry;
    // Dual-write under ASIN so the same Correct is recalled when cast exposes ASIN
    // or when library match recovers ASIN after a chapter-only session.
    if (asin) {
      const asinKey = scopedCorrectionKey(username, `asin:${asin}`);
      store.overrides[asinKey] = { ...entry, contentFingerprint: `asin:${asin}` };
    }
    if (absItemId) {
      const absKey = scopedCorrectionKey(username, `abs:${absItemId}`);
      store.overrides[absKey] = { ...entry, contentFingerprint: `abs:${absItemId}` };
    }
    delete store.dismissals[writeKey];
    if (asin) delete store.dismissals[scopedCorrectionKey(username, `asin:${asin}`)];
    if (absItemId) delete store.dismissals[scopedCorrectionKey(username, `abs:${absItemId}`)];
    saveCorrections(store);
    return store;
  }

  const tmdbId = Number(input.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) throw new Error('tmdbId required');

  const sameTitle = Boolean(
    prev && prev.tmdbId === tmdbId && prev.type === input.type
  );
  const explicitSeason =
    input.seasonNumber != null && Number(input.seasonNumber) > 0
      ? Math.floor(Number(input.seasonNumber))
      : null;
  const explicitEpisode =
    input.episodeNumber != null && Number(input.episodeNumber) > 0
      ? Math.floor(Number(input.episodeNumber))
      : null;
  const season = explicitSeason || (sameTitle ? prev?.seasonNumber : undefined);
  const episode = explicitEpisode || (sameTitle ? prev?.episodeNumber : undefined);
  const fingerprint =
    input.contentFingerprint != null
      ? String(input.contentFingerprint).trim() || undefined
      : sameTitle
        ? prev?.contentFingerprint
        : undefined;
  const mediaContentId =
    input.mediaContentId != null
      ? String(input.mediaContentId).trim() || undefined
      : sameTitle
        ? prev?.mediaContentId
        : undefined;
  store.overrides[writeKey] = {
    tmdbId,
    type: input.type,
    title: input.title ?? (sameTitle ? prev?.title : undefined),
    at: new Date().toISOString(),
    ...(season && episode ? { seasonNumber: season, episodeNumber: episode } : {}),
    ...(fingerprint ? { contentFingerprint: fingerprint } : {}),
    ...(mediaContentId ? { mediaContentId } : {}),
  };
  // Choosing a correction supersedes prior dismissals for this key.
  delete store.dismissals[writeKey];
  saveCorrections(store);
  return store;
}

/** Update only season/episode on an existing override (or create one from a known match). */
export function setEpisodeOverride(
  key: string,
  input: {
    tmdbId: number;
    type: 'tv' | 'movie';
    title?: string;
    seasonNumber: number;
    episodeNumber: number;
    contentFingerprint?: string | null;
    mediaContentId?: string | null;
  },
  username?: string | null
): CorrectionStore {
  return setOverride(
    key,
    {
      tmdbId: input.tmdbId,
      type: input.type,
      title: input.title,
      seasonNumber: input.seasonNumber,
      episodeNumber: input.episodeNumber,
      contentFingerprint: input.contentFingerprint,
      mediaContentId: input.mediaContentId,
    },
    username
  );
}

/** Remove override + dismissals for a cast key (re-enable automatic lookup). */
export function clearCorrection(key: string, username?: string | null): CorrectionStore {
  const store = loadCorrections();
  const writeKey = scopedCorrectionKey(username, key);
  delete store.dismissals[writeKey];
  delete store.overrides[writeKey];
  // Also clear legacy unscoped key for this user when present.
  if (writeKey !== key) {
    delete store.dismissals[key];
    delete store.overrides[key];
  }
  saveCorrections(store);
  return store;
}

export function correctionStatus(
  key: string,
  username?: string | null
): {
  hasOverride: boolean;
  dismissedCount: number;
  override: Override | null;
} {
  const store = loadCorrections();
  const oKey = resolveOverrideKey(store, key, username);
  const dKey = resolveDismissalKey(store, key, username);
  const override = store.overrides[oKey] || null;
  return {
    hasOverride: Boolean(override),
    dismissedCount: (store.dismissals[dKey] || []).length,
    override,
  };
}
