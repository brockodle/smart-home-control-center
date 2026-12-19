import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { publishLocalChange } from './dataSync.js';

const HISTORY_PATH = `${DATA_DIR}/now-playing-history.json`;
const MAX_RECENT = 12;
const MAX_WATCHES = 80;

export type HistoryMediaType = 'tv' | 'movie' | 'youtube' | 'audiobook';

export type HistoryRecent = {
  tmdbId?: number;
  youtubeVideoId?: string;
  type: HistoryMediaType;
  title: string;
  posterUrl?: string | null;
  seasonNumber?: number;
  episodeNumber?: number;
  at: string;
  source: 'override' | 'launch' | 'upnext' | 'binge';
};

export type HistoryWatch = {
  tmdbId: number;
  type: 'tv';
  title: string;
  seasonNumber: number;
  episodeNumber: number;
  at: string;
  entityId?: string;
  appKey?: string;
  source: 'sync' | 'override' | 'launch' | 'confirm';
};

export type UserHistory = {
  apps: Record<string, { recent: HistoryRecent[] }>;
  watches: HistoryWatch[];
};

export type NowPlayingHistoryStore = {
  users: Record<string, UserHistory>;
  seriesActors?: Record<string, { username: string; at: string }>;
};

function emptyUser(): UserHistory {
  return { apps: {}, watches: [] };
}

function emptyStore(): NowPlayingHistoryStore {
  return { users: {}, seriesActors: {} };
}

export function normalizeAppKey(raw?: string | null): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^com\./, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 64);
}

/**
 * Map package ids / display names onto one history + presence bucket.
 * Without this, `com.wbd.stream` and `Max` split recents and bump presence.
 */
const APP_KEY_CANONICAL: Record<string, string> = {
  wbd_stream: 'max',
  hbo_max: 'max',
  hbomax: 'max',
  max: 'max',
  hulu: 'hulu',
  hulu_plus: 'hulu',
  hulu_livingroomplus: 'hulu',
  netflix: 'netflix',
  netflix_ninja: 'netflix',
  disney_plus: 'disney_plus',
  disneyplus: 'disney_plus',
  disney_disneyplus: 'disney_plus',
  prime_video: 'prime_video',
  amazon_prime_video: 'prime_video',
  amazon_amazonvideo_livingroom: 'prime_video',
  amazon_video: 'prime_video',
  paramount_plus: 'paramount_plus',
  paramountplus: 'paramount_plus',
  cbs_ott: 'paramount_plus',
  peacock: 'peacock',
  peacocktv_peacockandroid: 'peacock',
  apple_tv: 'apple_tv',
  apple_atve_androidtv_appletv: 'apple_tv',
  youtube: 'youtube',
  google_android_youtube_tv: 'youtube',
  google_android_youtube_tvunplugged: 'youtube',
  google_android_apps_youtube_music: 'youtube',
  youtube_music: 'youtube',
  youtube_tv: 'youtube',
  jellyfin: 'jellyfin',
  jellyfin_androidtv: 'jellyfin',
  audible: 'audible',
  audible_playersdk_app: 'audible',
  audiobookshelf: 'audiobookshelf',
  spotify: 'spotify',
  spotify_tv_android: 'spotify',
  plex: 'plex',
  plexapp_android: 'plex',
};

/** Canonical app key for presence / corrections / recent history. */
export function canonicalizeAppKey(raw?: string | null): string {
  const key = normalizeAppKey(raw);
  if (!key) return '';
  return APP_KEY_CANONICAL[key] || key;
}

export function readHistoryStore(): NowPlayingHistoryStore {
  try {
    if (!fs.existsSync(HISTORY_PATH)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')) as NowPlayingHistoryStore;
    return {
      users: raw.users && typeof raw.users === 'object' ? raw.users : {},
      seriesActors: raw.seriesActors && typeof raw.seriesActors === 'object' ? raw.seriesActors : {},
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: NowPlayingHistoryStore): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(HISTORY_PATH, JSON.stringify(store, null, 2));
  try {
    publishLocalChange('np-history');
  } catch {
    /* sync kind may not exist yet during early boot */
  }
}

function ensureUser(store: NowPlayingHistoryStore, username: string): UserHistory {
  const key = username.trim() || 'household';
  if (!store.users[key]) store.users[key] = emptyUser();
  const u = store.users[key];
  if (!u.apps) u.apps = {};
  if (!Array.isArray(u.watches)) u.watches = [];
  return u;
}

function recentDedupeKey(r: HistoryRecent): string {
  if (r.youtubeVideoId) return `yt:${r.youtubeVideoId}`;
  if (r.tmdbId) return `${r.type}:${r.tmdbId}`;
  return `${r.type}:${r.title.toLowerCase()}`;
}

/** Record a title the user picked / confirmed for an app (cold-start suggestions). */
export function recordAppRecent(
  username: string,
  appRaw: string | null | undefined,
  entry: Omit<HistoryRecent, 'at'> & { at?: string }
): void {
  const appKey = canonicalizeAppKey(appRaw) || normalizeAppKey(appRaw);
  if (!appKey) return;
  const store = readHistoryStore();
  const user = ensureUser(store, username);
  if (!user.apps[appKey]) user.apps[appKey] = { recent: [] };
  const list = user.apps[appKey].recent;
  const next: HistoryRecent = { ...entry, at: entry.at || new Date().toISOString() };
  const key = recentDedupeKey(next);
  user.apps[appKey].recent = [next, ...list.filter((r) => recentDedupeKey(r) !== key)].slice(
    0,
    MAX_RECENT
  );
  if (next.tmdbId && next.type === 'tv') {
    store.seriesActors = store.seriesActors || {};
    store.seriesActors[String(next.tmdbId)] = {
      username: username.trim() || 'household',
      at: next.at,
    };
  }
  writeStore(store);
}

/** Record an episode watch (binge / override) and optionally set series actor. */
export function recordWatch(
  username: string | null | undefined,
  watch: Omit<HistoryWatch, 'at'> & { at?: string }
): void {
  const store = readHistoryStore();
  const userKey = (username || '').trim() || seriesActorUsername(store, watch.tmdbId) || '';
  if (!userKey) {
    // Still note series actor gap — Up Next progress is updated by caller.
    return;
  }
  const user = ensureUser(store, userKey);
  const next: HistoryWatch = { ...watch, at: watch.at || new Date().toISOString() };
  const dedupe = `${next.tmdbId}:${next.seasonNumber}:${next.episodeNumber}`;
  user.watches = [
    next,
    ...user.watches.filter(
      (w) => `${w.tmdbId}:${w.seasonNumber}:${w.episodeNumber}` !== dedupe
    ),
  ].slice(0, MAX_WATCHES);

  store.seriesActors = store.seriesActors || {};
  store.seriesActors[String(next.tmdbId)] = { username: userKey, at: next.at };

  if (watch.appKey) {
    recordAppRecentSilent(store, userKey, watch.appKey, {
      tmdbId: watch.tmdbId,
      type: 'tv',
      title: watch.title,
      seasonNumber: watch.seasonNumber,
      episodeNumber: watch.episodeNumber,
      source: 'binge',
      at: next.at,
    });
  }
  writeStore(store);
}

function recordAppRecentSilent(
  store: NowPlayingHistoryStore,
  username: string,
  appKey: string,
  entry: HistoryRecent
): void {
  const user = ensureUser(store, username);
  if (!user.apps[appKey]) user.apps[appKey] = { recent: [] };
  const key = recentDedupeKey(entry);
  user.apps[appKey].recent = [
    entry,
    ...user.apps[appKey].recent.filter((r) => recentDedupeKey(r) !== key),
  ].slice(0, MAX_RECENT);
}

export function seriesActorUsername(
  store: NowPlayingHistoryStore,
  tmdbId: number
): string | null {
  const hit = store.seriesActors?.[String(tmdbId)];
  return hit?.username || null;
}

export function setSeriesActor(tmdbId: number, username: string): void {
  if (!(tmdbId > 0) || !username.trim()) return;
  const store = readHistoryStore();
  store.seriesActors = store.seriesActors || {};
  store.seriesActors[String(tmdbId)] = {
    username: username.trim(),
    at: new Date().toISOString(),
  };
  writeStore(store);
}

export function listAppRecents(username: string, appRaw: string | null | undefined): HistoryRecent[] {
  const appKey = canonicalizeAppKey(appRaw) || normalizeAppKey(appRaw);
  if (!appKey) return [];
  const store = readHistoryStore();
  const user = store.users[username.trim()];
  if (!user?.apps) return [];

  // Merge canonical + legacy package buckets (e.g. wbd_stream + max).
  const keys = new Set<string>([appKey]);
  for (const [alias, canon] of Object.entries(APP_KEY_CANONICAL)) {
    if (canon === appKey) keys.add(alias);
  }
  const rawKey = normalizeAppKey(appRaw);
  if (rawKey) keys.add(rawKey);

  const byDedupe = new Map<string, HistoryRecent>();
  for (const k of keys) {
    for (const r of user.apps[k]?.recent || []) {
      const id = recentDedupeKey(r);
      const prev = byDedupe.get(id);
      if (!prev || (r.at || '') > (prev.at || '')) byDedupe.set(id, r);
    }
  }
  return [...byDedupe.values()]
    .sort((a, b) => (b.at || '').localeCompare(a.at || ''))
    .slice(0, MAX_RECENT);
}

export { HISTORY_PATH };
