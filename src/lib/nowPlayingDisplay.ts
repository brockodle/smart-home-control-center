import type { HaMediaAttrs, HaMediaEntity, NowPlayingMeta, JellyfinNowPlayingItem, JellyfinSession, NowPlayingDeviceTier, NowPlayingCapabilities } from './nowPlayingTypes';
import { MediaFeature } from './nowPlayingTypes';
import { withAppBase } from './appBase';
import { api } from './api';
import { decodeMediaText } from './decodeMediaText';
import {
  categorizeMediaPlayer,
  mediaPlayerInNowPlayingPool,
} from './mediaPlayerSpeakers';
import { looksLikeAudiobookCast } from './audiobookCastHeuristics';

export function hasMediaFeature(attrs: HaMediaAttrs | undefined, bit: number): boolean {
  const flags = Number(attrs?.supported_features ?? 0);
  return Number.isFinite(flags) && (flags & bit) === bit;
}

export function formatMediaTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
  }
  return `${m.toString().padStart(2, '0')}:${r.toString().padStart(2, '0')}`;
}

/** Live remaining-time phrase for near-end / binge copy (not the 2-minute trigger). */
export function formatRemainingLeftPhrase(remainingSec: number): string {
  if (!Number.isFinite(remainingSec)) return 'is almost over';
  const s = Math.max(0, Math.round(remainingSec));
  if (s <= 0) return 'is ending now';
  if (s < 60) return `has ${s} second${s === 1 ? '' : 's'} left`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (r === 0) return `has ${m} minute${m === 1 ? '' : 's'} left`;
  if (m === 1) return `has 1 minute ${r} second${r === 1 ? '' : 's'} left`;
  return `has ${m} minutes ${r} second${r === 1 ? '' : 's'} left`;
}

export function estimatedMediaPosition(attrs?: HaMediaAttrs, state?: string): number {
  const base = Number(attrs?.media_position || 0);
  // Only live `playing` extrapolates. `paused` / `on` must freeze the seek bar.
  if (state !== 'playing' || !attrs?.media_position_updated_at) return base;
  const updated = Date.parse(attrs.media_position_updated_at);
  if (!Number.isFinite(updated)) return base;
  return base + (Date.now() - updated) / 1000;
}

/** Aligned with server `nativeEpisodePin` — binge checks near ~2 minutes remaining. */
const NP_NEAR_END_REMAINING_S = 120;
const NP_NEAR_END_RATIO = 0.92;
/** Keep polling briefly after near-end so a binge-assumption write can be picked up. */
export const BINGE_POLL_AFTER_NEAR_END_MS = 90_000;

export function isNearEndPlayback(position: number, duration: number): boolean {
  if (!(duration > 30) || !(position >= 0)) return false;
  const remaining = duration - position;
  if (remaining <= NP_NEAR_END_REMAINING_S) return true;
  return position / duration >= NP_NEAR_END_RATIO;
}

export function mediaSubtitle(attrs?: HaMediaAttrs): string {
  return (
    attrs?.media_artist ||
    attrs?.media_series_title ||
    attrs?.media_album_name ||
    attrs?.app_name ||
    attrs?.source ||
    ''
  );
}

export function entityPictureUrl(
  entityId: string,
  cacheKey?: string | null,
  width = 480
): string {
  const params = new URLSearchParams();
  params.set('w', String(width));
  if (cacheKey) {
    let h = 0;
    for (let i = 0; i < cacheKey.length; i++) {
      h = (Math.imul(31, h) + cacheKey.charCodeAt(i)) | 0;
    }
    params.set('v', (h >>> 0).toString(36));
  }
  return withAppBase(
    `/api/ha/entity-picture/${encodeURIComponent(entityId)}?${params.toString()}`
  );
}

function pictureIdentity(picture?: string | null): string {
  const raw = attrText(picture);
  if (!raw) return '';
  // HA proxy URLs often rotate query tokens — identity is the path only.
  const q = raw.indexOf('?');
  return q === -1 ? raw : raw.slice(0, q);
}

/** Changes whenever cast media identity / artwork changes — use to bust img cache. */
export function mediaArtCacheKey(entity: HaMediaEntity | null | undefined): string {
  if (!entity) return '';
  const a = entity.attributes;
  return [
    entity.entity_id,
    a?.media_title || '',
    a?.media_series_title || '',
    a?.media_content_id || '',
    a?.media_season ?? '',
    a?.media_episode ?? '',
    pictureIdentity(a?.entity_picture),
    a?.app_name || a?.app_id || '',
  ].join('|');
}

export function parseMediaNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function formatEpisodeCode(season?: number | null, episode?: number | null): string {
  if (!season || !episode) return '';
  return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}
/** Only use enrichment fields when matched + confident (TMDB / Jellyfin / override). */
export function trustedMeta(meta: NowPlayingMeta | null | undefined): NowPlayingMeta | null {
  if (!meta?.matched) return null;
  if (meta.confident === false) return null;
  return meta;
}

export function isStickyOverrideMeta(meta: NowPlayingMeta | null | undefined): boolean {
  const trusted = trustedMeta(meta);
  if (!trusted) return false;
  return trusted.source === 'override' || Boolean(trusted.correction?.hasOverride);
}

/** Last resolved art URL per cast identity — survives NP page unmount / meta refetch gaps. */
const lastNpArtByKey = new Map<string, string>();

export function rememberNpArtUrl(entity: HaMediaEntity | null | undefined, url: string | null): void {
  if (!entity || !url) return;
  lastNpArtByKey.set(mediaArtCacheKey(entity), url);
}

export function recalledNpArtUrl(entity: HaMediaEntity | null | undefined): string | null {
  if (!entity) return null;
  return lastNpArtByKey.get(mediaArtCacheKey(entity)) ?? null;
}

function sameNpIdentity(a: NowPlayingMeta, b: NowPlayingMeta): boolean {
  if (a.tmdbId && b.tmdbId && a.tmdbId === b.tmdbId) {
    if (a.type === 'tv' || b.type === 'tv') {
      return (
        (a.seasonNumber ?? null) === (b.seasonNumber ?? null) &&
        (a.episodeNumber ?? null) === (b.episodeNumber ?? null)
      );
    }
    return a.type === b.type;
  }
  if (a.audibleAsin && a.audibleAsin === b.audibleAsin) return true;
  if (a.youtubeVideoId && a.youtubeVideoId === b.youtubeVideoId) return true;
  if (a.absItemId && a.absItemId === b.absItemId) return true;
  if (a.jellyfinId && a.jellyfinId === b.jellyfinId) return true;
  return false;
}

function mergeNpVisuals(prev: NowPlayingMeta, incoming: NowPlayingMeta): NowPlayingMeta {
  return {
    ...incoming,
    posterUrl: incoming.posterUrl || prev.posterUrl,
    backdropUrl: incoming.backdropUrl || prev.backdropUrl,
    episodeStillUrl: incoming.episodeStillUrl || prev.episodeStillUrl,
    logoUrl: incoming.logoUrl || prev.logoUrl,
  };
}

/** Keep Identify/Correct meta through empty NP ticks and unmatched refetches. */
export function retainNowPlayingMeta(
  prev: NowPlayingMeta | null,
  incoming: NowPlayingMeta | null | undefined,
  opts?: { entityGone?: boolean }
): NowPlayingMeta | null {
  if (opts?.entityGone) {
    return isStickyOverrideMeta(prev) ? prev : null;
  }
  if (incoming?.matched && incoming.confident !== false) {
    if (prev?.matched && sameNpIdentity(prev, incoming)) {
      return mergeNpVisuals(prev, incoming);
    }
    return incoming;
  }
  if (isStickyOverrideMeta(prev)) return prev;
  if (prev?.matched && !incoming) return prev;
  return incoming
    ? { matched: false, confident: false, correction: incoming.correction }
    : { matched: false, confident: false };
}

/** ECP duration, or TMDB runtime when ECP reported a position tick. */
export function nowPlayingDurationSec(
  attrs?: HaMediaAttrs | null,
  meta?: NowPlayingMeta | null
): number {
  const ecp = Number(attrs?.media_duration || 0);
  if (ecp > 0) return ecp;
  const hasPos = attrs?.media_position != null && Number.isFinite(Number(attrs.media_position));
  const tmdb = Number(meta?.runtimeSec || 0);
  if (hasPos && tmdb > 0) return tmdb;
  return 0;
}
export function jellyfinDeviceLooksPreferred(
  deviceName: string | null | undefined,
  preferredDeviceName?: string | null
): boolean {
  const name = (deviceName || '').trim();
  if (!name) return false;
  const needle = (preferredDeviceName || 'Rivendell').toLowerCase();
  const lower = name.toLowerCase();
  return lower.includes(needle) || /rock.?u|rivendell|game.?room/i.test(name);
}

/** True for movie/episode/video sessions — excludes music / audiobook clients. */
export function jellyfinItemIsVideo(
  item: JellyfinNowPlayingItem | null | undefined
): boolean {
  if (!item) return false;
  if (!item.Id && !item.Name) return false;
  const typeName = (item.Type || '').toLowerCase();
  if (
    typeName === 'audio' ||
    typeName === 'audiobook' ||
    typeName === 'musicalbum' ||
    typeName === 'musicartist' ||
    typeName === 'musicvideo' ||
    typeName === 'playlist'
  ) {
    return false;
  }
  if (
    typeName === 'movie' ||
    typeName === 'episode' ||
    typeName === 'video' ||
    typeName === 'trailer' ||
    typeName === 'recording'
  ) {
    return true;
  }
  // Episode-shaped without Type, or unknown video client.
  if (item.SeriesName) return true;
  return Boolean(item.Name || item.Id);
}

/**
 * True when the HA media_player is the same physical device as the Jellyfin session.
 * Prefer preferredDeviceName / Rock U heuristics; optional exact DeviceName↔friendly_name match.
 */
export function jellyfinSessionMatchesHaEntity(
  session: JellyfinSession | null | undefined,
  entity: HaMediaEntity | null | undefined,
  preferredDeviceName?: string | null
): boolean {
  if (!session || !entity) return false;
  const device = (session.DeviceName || '').trim();
  if (!device) return false;
  if (isRockUMediaPlayer(entity.entity_id) || isRivendellMediaPlayer(entity.entity_id)) {
    return jellyfinDeviceLooksPreferred(device, preferredDeviceName);
  }
  const entityLabel = `${entity.name || ''} ${entity.entity_id}`.toLowerCase();
  const d = device.toLowerCase();
  if (entityLabel.includes(d) || d.includes((entity.name || '').toLowerCase().trim())) {
    return Boolean(entity.name && entity.name.trim());
  }
  // Power Crystal / Android TV name overlap
  if (
    /power.?crystal/i.test(device) &&
    /power.?crystal/i.test(entityLabel)
  ) {
    return true;
  }
  // Rock U / Roku name overlap
  if (/rock.?u/i.test(device) && /rock.?u|roku/i.test(entityLabel)) {
    return true;
  }
  return false;
}

/**
 * Pick a Jellyfin Now Playing session for the control-center NP surface.
 * Prefers preferred-room / game-room video; optionally falls back to any video client.
 */
export function pickJellyfinRoomSession(
  sessions: JellyfinSession[],
  preferredDeviceName?: string | null,
  opts?: { allowAnyFallback?: boolean; videoOnly?: boolean }
): JellyfinSession | null {
  const videoOnly = opts?.videoOnly !== false;
  const withItem = sessions.filter((s) => {
    if (!(s.NowPlayingItem?.Id || s.NowPlayingItem?.Name)) return false;
    if (videoOnly && !jellyfinItemIsVideo(s.NowPlayingItem)) return false;
    return true;
  });
  if (!withItem.length) return null;
  const needle = (preferredDeviceName || 'Rivendell').toLowerCase();
  const preferred =
    withItem.find((s) => (s.DeviceName || '').toLowerCase().includes(needle)) ||
    withItem.find((s) => /rock.?u|rivendell|game.?room|power.?crystal/i.test(s.DeviceName || ''));
  if (preferred) return preferred;
  // Blind withItem[0] can latch onto a phone/browser — only when explicitly allowed.
  if (opts?.allowAnyFallback === false) return null;
  return withItem[0] || null;
}

export function jellyfinItemImageUrl(
  item: JellyfinNowPlayingItem,
  maxHeight = 480,
  opts?: { preferEpisodeStill?: boolean }
): string | null {
  const isEpisode = jellyfinItemIsEpisode(item);
  // Episode Primary on the episode Id is the screenshot; PrimaryImageItemId is usually the series poster.
  const id = opts?.preferEpisodeStill && isEpisode
    ? item.Id || item.PrimaryImageItemId || item.SeriesId
    : isEpisode
      ? item.SeriesId || item.PrimaryImageItemId || item.Id
      : item.PrimaryImageItemId || item.Id || item.SeriesId;
  if (!id) return null;
  return withAppBase(`/api/jellyfin/items/${encodeURIComponent(id)}/image?maxHeight=${maxHeight}`);
}

/** Build Now Playing meta directly from Jellyfin (logo filled separately via TMDB). */
export function metaFromJellyfinItem(item: JellyfinNowPlayingItem): NowPlayingMeta {
  const typeName = (item.Type || '').toLowerCase();
  const isEpisode = typeName === 'episode' || Boolean(item.SeriesName && typeName !== 'movie');
  const episodeStillUrl = isEpisode ? jellyfinItemImageUrl(item, 720, { preferEpisodeStill: true }) : null;
  const posterUrl =
    jellyfinItemImageUrl(item, 480, { preferEpisodeStill: false }) || episodeStillUrl;
  const title = (isEpisode ? item.SeriesName || item.Name : item.Name) || 'Jellyfin';
  return {
    matched: true,
    confident: true,
    source: 'jellyfin',
    type: isEpisode ? 'tv' : 'movie',
    title,
    overview: item.Overview || null,
    year: item.ProductionYear != null ? String(item.ProductionYear) : null,
    posterUrl,
    backdropUrl: episodeStillUrl || posterUrl,
    episodeStillUrl,
    seasonNumber: item.ParentIndexNumber ?? null,
    episodeNumber: item.IndexNumber ?? null,
    episodeName: isEpisode ? item.Name || null : null,
    episodeOverview: isEpisode ? item.Overview || null : null,
    jellyfinId: item.Id,
  };
}

/** Build NP meta from Home Cinema catalog fields on the synthetic entity. */
export function metaFromHomeCinemaEntity(entity: HaMediaEntity): NowPlayingMeta | null {
  if (!entity.entity_id.startsWith('home_cinema:')) return null;
  const a = entity.attributes;
  if (!a) return null;
  const contentType = String(a.media_content_type || '').toLowerCase();
  const isMusic = contentType === 'music';
  if (isMusic) return null;

  const isGame = contentType === 'game';
  if (isGame) {
    const title = attrText(a.media_title) || entity.name || 'Game';
    const poster =
      attrText(a.hc_poster_url) ||
      attrText(a.entity_picture) ||
      null;
    if (!title && !poster) return null;
    return {
      matched: true,
      confident: true,
      source: 'home_cinema',
      type: 'game',
      title,
      overview: attrText(a.hc_overview) || null,
      year: a.hc_year != null ? String(a.hc_year) : null,
      genres: Array.isArray(a.hc_genres)
        ? a.hc_genres.map((g) => String(g).trim()).filter(Boolean)
        : undefined,
      posterUrl: poster,
      backdropUrl: attrText(a.hc_backdrop_url) || poster,
      logoUrl: null,
      tagline: attrText(a.hc_tagline) || null,
    };
  }

  const season = parseMediaNumber(a.media_season);
  const episode = parseMediaNumber(a.media_episode);
  const series = attrText(a.media_series_title);
  const isTv =
    contentType === 'tvshow' ||
    contentType === 'tv' ||
    Boolean(series && (season != null || episode != null || a.media_episode_title));

  const title =
    (isTv ? series || attrText(a.media_title) : attrText(a.media_title)) ||
    entity.name ||
    'Home Cinema';
  const poster =
    attrText(a.hc_poster_url) ||
    attrText(a.entity_picture) ||
    null;
  const episodeStill = attrText(a.hc_episode_still_url) || null;
  const backdrop =
    attrText(a.hc_backdrop_url) ||
    episodeStill ||
    poster;
  const overview =
    (isTv ? attrText(a.hc_episode_overview) || attrText(a.hc_overview) : attrText(a.hc_overview)) ||
    null;
  const genres = Array.isArray(a.hc_genres)
    ? a.hc_genres.map((g) => String(g).trim()).filter(Boolean)
    : undefined;
  const tmdbId =
    typeof a.hc_tmdb_id === 'number' && Number.isFinite(a.hc_tmdb_id)
      ? a.hc_tmdb_id
      : undefined;
  const hasCatalog =
    Boolean(overview || poster || backdrop || a.hc_logo_url || tmdbId || season != null);

  if (!hasCatalog && !attrText(a.media_title) && !series) return null;

  return {
    matched: true,
    confident: true,
    source: 'home_cinema',
    type: isTv ? 'tv' : 'movie',
    tmdbId,
    title,
    overview,
    year: a.hc_year != null ? String(a.hc_year) : null,
    genres,
    rating: typeof a.hc_rating === 'number' ? a.hc_rating : null,
    posterUrl: poster,
    backdropUrl: backdrop,
    logoUrl: attrText(a.hc_logo_url) || null,
    seasonNumber: season,
    episodeNumber: episode,
    episodeName: isTv
      ? attrText(a.media_episode_title) || null
      : null,
    episodeOverview: isTv ? attrText(a.hc_episode_overview) || overview : null,
    episodeStillUrl: isTv ? episodeStill : null,
  };
}

function jellyfinItemIsEpisode(item: JellyfinNowPlayingItem): boolean {
  const typeName = (item.Type || '').toLowerCase();
  return typeName === 'episode' || Boolean(item.SeriesName && typeName !== 'movie');
}

/** Overlay Jellyfin NowPlayingItem (+ optional PlayState) onto a matching HA entity. */
export function mergeJellyfinIntoEntity(
  entity: HaMediaEntity,
  item: JellyfinNowPlayingItem,
  playState?: JellyfinSession['PlayState'] | null
): HaMediaEntity {
  const isEpisode = jellyfinItemIsEpisode(item);
  const positionTicks = playState?.PositionTicks;
  const hasPlayState = playState != null;
  const paused = Boolean(playState?.IsPaused);
  const durationTicks =
    typeof item.RunTimeTicks === 'number' && Number.isFinite(item.RunTimeTicks)
      ? item.RunTimeTicks
      : null;
  const hasPosition = typeof positionTicks === 'number' && Number.isFinite(positionTicks);
  const positionSec = hasPosition ? positionTicks / 10_000_000 : null;
  const prevPos = Number(entity.attributes?.media_position);
  const prevAt = entity.attributes?.media_position_updated_at;
  const positionUnchanged =
    positionSec != null &&
    Number.isFinite(prevPos) &&
    Math.abs(prevPos - positionSec) <= 0.75;
  return {
    ...entity,
    state: hasPlayState ? (paused ? 'paused' : 'playing') : entity.state,
    attributes: {
      ...entity.attributes,
      media_title: isEpisode
        ? item.SeriesName || item.Name || entity.attributes?.media_title
        : item.Name || entity.attributes?.media_title,
      media_series_title: item.SeriesName || entity.attributes?.media_series_title,
      media_season: item.ParentIndexNumber ?? entity.attributes?.media_season,
      media_episode: item.IndexNumber ?? entity.attributes?.media_episode,
      media_content_id: item.Id || entity.attributes?.media_content_id,
      media_content_type: isEpisode
        ? 'tvshow'
        : (item.Type || '').toLowerCase() === 'movie'
          ? 'movie'
          : entity.attributes?.media_content_type,
      media_position: positionSec ?? entity.attributes?.media_position,
      media_duration:
        durationTicks != null
          ? durationTicks / 10_000_000
          : entity.attributes?.media_duration,
      media_position_updated_at: hasPosition
        ? positionUnchanged && typeof prevAt === 'string' && prevAt.trim()
          ? prevAt
          : new Date().toISOString()
        : entity.attributes?.media_position_updated_at,
      app_name: entity.attributes?.app_name || 'Jellyfin',
      app_id: entity.attributes?.app_id || 'org.jellyfin.androidtv',
    },
  };
}

/**
 * When Jellyfin reports NowPlayingItem but HA has no matching cast candidate,
 * synthesize a media_player-shaped entity so Now Playing UI can appear.
 * Prefer a mapped HA id only when the session is the preferred room device.
 */
export function entityFromJellyfinSession(
  session: JellyfinSession,
  preferredEntityId?: string | null,
  preferredDeviceName?: string | null
): HaMediaEntity | null {
  const item = session.NowPlayingItem;
  if (!item?.Id && !item?.Name) return null;
  const isEpisode = jellyfinItemIsEpisode(item);
  const paused = Boolean(session.PlayState?.IsPaused);
  const positionTicks = session.PlayState?.PositionTicks;
  const durationTicks =
    typeof item.RunTimeTicks === 'number' && Number.isFinite(item.RunTimeTicks)
      ? item.RunTimeTicks
      : null;
  const deviceName = (session.DeviceName || '').trim() || 'Jellyfin';
  const roomMatch = jellyfinDeviceLooksPreferred(deviceName, preferredDeviceName);
  const entityId =
    roomMatch && preferredEntityId
      ? preferredEntityId
      : session.Id
        ? `jellyfin:${session.Id}`
        : `jellyfin:${deviceName.toLowerCase().replace(/\s+/g, '_')}`;
  return {
    entity_id: entityId,
    state: paused ? 'paused' : 'playing',
    name: deviceName,
    domain: 'media_player',
    attributes: {
      friendly_name: deviceName,
      media_title: isEpisode ? item.SeriesName || item.Name : item.Name,
      media_series_title: item.SeriesName,
      media_season: item.ParentIndexNumber,
      media_episode: item.IndexNumber,
      media_content_id: item.Id,
      media_content_type: isEpisode ? 'tvshow' : 'movie',
      media_position:
        typeof positionTicks === 'number' && Number.isFinite(positionTicks)
          ? positionTicks / 10_000_000
          : undefined,
      media_duration: durationTicks != null ? durationTicks / 10_000_000 : undefined,
      media_position_updated_at:
        typeof positionTicks === 'number' && Number.isFinite(positionTicks)
          ? new Date().toISOString()
          : undefined,
      app_name: 'Jellyfin',
      app_id: 'org.jellyfin.androidtv',
      // Enough feature bits for play/pause / prev / next / volume in the UI.
      supported_features:
        MediaFeature.PAUSE |
        MediaFeature.PLAY |
        MediaFeature.PREVIOUS_TRACK |
        MediaFeature.NEXT_TRACK |
        MediaFeature.VOLUME_SET,
    },
  };
}

export function haSeasonEpisode(attrs?: HaMediaAttrs): {
  season: number | null;
  episode: number | null;
} {
  return {
    season: parseMediaNumber(attrs?.media_season),
    episode: parseMediaNumber(attrs?.media_episode),
  };
}

/** Known Android / Cast app ids → short labels for UI. */
const APP_LABELS: Record<string, string> = {
  'com.google.android.youtube.tv': 'YouTube',
  'com.google.android.youtube.tvunplugged': 'YouTube TV',
  'com.google.android.apps.youtube.music': 'YouTube Music',
  'com.netflix.ninja': 'Netflix',
  'com.disney.disneyplus': 'Disney+',
  'com.hulu.plus': 'Hulu',
  'com.hulu.livingroomplus': 'Hulu',
  'com.amazon.amazonvideo.livingroom': 'Prime Video',
  'com.wbd.stream': 'Max',
  'com.cbs.ott': 'Paramount+',
  'com.peacocktv.peacockandroid': 'Peacock',
  'com.apple.atve.androidtv.appletv': 'Apple TV',
  'com.spotify.tv.android': 'Spotify',
  'com.plexapp.android': 'Plex',
  'org.jellyfin.androidtv': 'Jellyfin',
  'com.google.android.apps.chromecast.app': 'Chromecast',
};

export function formatAppLabel(raw?: string | null): string {
  if (!raw) return '';
  const key = raw.trim();
  if (!key) return '';
  if (APP_LABELS[key]) return APP_LABELS[key];
  // Package-style id → last segment, lightly cleaned
  if (key.includes('.')) {
    const last = key.split('.').pop() || key;
    return last.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return key;
}

export function attrText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return decodeMediaText(value);
}

/** Android TV / Roku home / screensaver / settings — not real cast media. */
const IDLE_APP_RE =
  /launcherx|dreamx|tvlauncher|leanbacklauncher|android\.tv\.settings|backdrop|screensaver|daydream|com\.google\.android\.apps\.tv\.launcher|com\.google\.android\.apps\.tv\.dreamx|com\.google\.android\.tvlauncher|com\.android\.systemui|de\.cyberdream\.tv\.launcher|roku dynamic menu|roku home|native ui/i;

const IDLE_APP_LABELS = new Set([
  'launcherx',
  'dreamx',
  'launcher',
  'home',
  'backdrop',
  'backdrop daydream',
  'daydream',
  'roku',
  'roku dynamic menu',
  'roku home',
  'native ui',
]);

export function isIdleHomeApp(attrs?: HaMediaAttrs): boolean {
  const appId = attrText(attrs?.app_id).toLowerCase();
  if (appId.startsWith('home_cinema')) return false;
  const raw = [attrs?.app_name, attrs?.app_id, attrs?.source].map(attrText).filter(Boolean).join(' ');
  if (!raw) return false;
  if (IDLE_APP_RE.test(raw)) return true;
  const label = formatAppLabel(attrs?.app_name || attrs?.app_id || attrs?.source).toLowerCase();
  return IDLE_APP_LABELS.has(label);
}

/** Audible / Audiobookshelf / audiobook — even when Chromecast reports content_type=music. */
export function castLooksLikeAudiobook(opts: {
  appName?: string | null;
  contentType?: string | null;
  mediaContentId?: string | null;
  source?: string | null;
  enrichType?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
}): boolean {
  return looksLikeAudiobookCast(opts);
}

/** Cast already has displayable media metadata (title / series / artist). */
export function hasUsableCastMeta(attrs?: HaMediaAttrs): boolean {
  if (!attrs || isIdleHomeApp(attrs)) return false;
  const title = attrText(attrs.media_title);
  const series = attrText(attrs.media_series_title);
  const artist = attrText(attrs.media_artist) || attrText(attrs.media_album_artist);
  if (series || artist) return true;
  if (!title) return false;
  // App-name-as-title (common Roku ECP) is not usable for Identify gating.
  const app = formatAppLabel(attrs.app_name || attrs.app_id || attrs.source).toLowerCase();
  if (app && title.toLowerCase() === app) return false;
  if (/^(netflix|hulu|disney|max|prime|youtube|jellyfin|roku)\b/i.test(title)) return false;
  return true;
}

function hasSessionMedia(e: HaMediaEntity): boolean {
  const a = e.attributes;
  if (isIdleHomeApp(a)) return false;
  // Prefer real media metadata over bare "app is open"
  if (
    attrText(a?.media_title) ||
    attrText(a?.entity_picture) ||
    attrText(a?.media_artist) ||
    attrText(a?.media_album_name) ||
    attrText(a?.media_series_title)
  ) {
    return true;
  }
  // App-only sessions (e.g. YouTube open) count unless it's the home launcher
  return Boolean(attrText(a?.app_name) || attrText(a?.app_id) || attrText(a?.source));
}

/** True transport playhead states. */
export function isActiveMediaState(state: string): boolean {
  return state === 'playing' || state === 'paused';
}

/**
 * Chromecast / Android TV often stay in `on` while an app is casting
 * (especially YouTube) without flipping to `playing` + title metadata.
 * Phone casts usually land on the Cast media_player (`playing`) instead.
 * Home launcher / idle apps are not Now Playing.
 */
export function isNowPlayingCandidate(e: HaMediaEntity): boolean {
  if (e.domain !== 'media_player') return false;
  if (e.unavailable || e.state === 'unavailable' || e.state === 'unknown') return false;
  if (e.state === 'off' || e.state === 'idle' || e.state === 'standby') return false;
  const isHomeCinema = e.entity_id.startsWith('home_cinema:');
  if (!isHomeCinema && isIdleHomeApp(e.attributes)) return false;
  if (isActiveMediaState(e.state) || (isHomeCinema && e.state === 'ending')) {
    return hasSessionMedia(e);
  }
  // Powered on with an active non-launcher app/session
  if (e.state === 'on') return hasSessionMedia(e);
  return false;
}

/** Prefer title; fall back to app / source label instead of bare "on". */
export function mediaDisplayTitle(e: HaMediaEntity): string {
  const a = e.attributes;
  const title = attrText(a?.media_title);
  if (title) return title;
  const app = formatAppLabel(a?.app_name || a?.app_id || a?.source);
  if (app) return app;
  if (isActiveMediaState(e.state)) return e.state;
  return mediaDeviceLabel(e);
}

export function mediaDisplaySubtitle(e: HaMediaEntity): string {
  const a = e.attributes;
  const artist =
    attrText(a?.media_artist) ||
    attrText(a?.media_series_title) ||
    attrText(a?.media_album_name);
  if (artist) return artist;
  const app = formatAppLabel(a?.app_name || a?.app_id || a?.source);
  if (attrText(a?.media_title) && app) return app;
  if (app && app !== mediaDisplayTitle(e)) return app;
  return mediaDeviceLabel(e);
}

/** Primary game-room Roku (Rock U) — demoted while offline / unused. */
export function isRockUMediaPlayer(entityId: string): boolean {
  return (
    entityId === 'media_player.game_room_rock_u' || entityId.startsWith('media_player.game_room_rock_u_')
  );
}

/** Game-room Android TV / Chromecast (preferred living-room target). */
export function isRivendellMediaPlayer(entityId: string): boolean {
  return (
    entityId === 'media_player.game_room_rivendell' ||
    entityId === 'media_player.game_room_tv' ||
    entityId.startsWith('media_player.game_room_tv_')
  );
}

/** Bedroom / secondary Google TV. */
export function isPowerCrystalMediaPlayer(entityId: string): boolean {
  return (
    entityId === 'media_player.power_crystal' ||
    entityId === 'media_player.power_crystal_2' ||
    entityId.startsWith('media_player.power_crystal_')
  );
}

/** Game-room Nest Hub (friendly Nebula + HA Cast NestHubXXXX duplicate). */
export function isNebulaMediaPlayer(entityId: string, nameHint = ''): boolean {
  const blob = `${entityId} ${nameHint}`.toLowerCase();
  if (/\bnebula\b/.test(blob)) return true;
  // Google Cast default ids/names before rename (e.g. NestHub6F6D).
  return /nesthub[0-9a-f]{3,}|\bnest_hub\b|\bnest.?hub\b/.test(blob);
}

export function mediaDeviceLabel(e: HaMediaEntity): string {
  // Synthetic Jellyfin entities must show the session DeviceName, not cast-target label.
  if (e.entity_id.startsWith('jellyfin:')) {
    return e.name || attrText(e.attributes?.friendly_name) || 'Jellyfin';
  }
  if (e.entity_id.startsWith('home_cinema:')) {
    return e.name || attrText(e.attributes?.friendly_name) || 'Home Cinema';
  }
  if (isRockUMediaPlayer(e.entity_id)) return 'Rock U';
  if (isRivendellMediaPlayer(e.entity_id)) return 'Rivendell';
  if (isPowerCrystalMediaPlayer(e.entity_id)) return 'Power Crystal';
  if (isNebulaMediaPlayer(e.entity_id, e.name || attrText(e.attributes?.friendly_name))) {
    return 'Nebula';
  }
  return e.name || e.attributes?.friendly_name || e.entity_id;
}

/** Treat `on`+session like playing for play/pause icon affordance. */
export function isMediaPlayingUi(state: string): boolean {
  return state === 'playing' || state === 'on';
}

function stateRank(state: string): number {
  if (state === 'playing') return 3;
  if (state === 'paused') return 2;
  if (state === 'on') return 1;
  return 0;
}
export function nowPlayingDeviceTier(entity: HaMediaEntity): NowPlayingDeviceTier {
  // Local Home Cinema playback should bump the room TV / cast target.
  if (entity.entity_id.startsWith('home_cinema:')) return -1;
  if (isRivendellMediaPlayer(entity.entity_id)) return 0;
  if (isPowerCrystalMediaPlayer(entity.entity_id)) return 1;
  if (entity.entity_id.startsWith('jellyfin:')) return 2;
  if (isRockUMediaPlayer(entity.entity_id)) return 3;
  const cat = categorizeMediaPlayer(
    entity.entity_id,
    entity.name || attrText(entity.attributes?.friendly_name),
    entity.attributes?.device_class
  );
  if (cat === 'tv') return 2;
  if (cat === 'smart_display') return 4;
  if (cat === 'speaker') return 5;
  return 5;
}

export const NP_OVERRIDE_KEY = 'touchscreen.nowPlayingOverride';

export function readNowPlayingOverride(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof sessionStorage !== 'undefined'
    ? sessionStorage
    : null
): string | null {
  try {
    const raw = storage?.getItem(NP_OVERRIDE_KEY)?.trim();
    return raw || null;
  } catch {
    return null;
  }
}

export function writeNowPlayingOverride(
  entityId: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = typeof sessionStorage !==
  'undefined'
    ? sessionStorage
    : null
): void {
  try {
    if (!entityId) {
      storage?.removeItem(NP_OVERRIDE_KEY);
      return;
    }
    storage?.setItem(NP_OVERRIDE_KEY, entityId);
  } catch {
    /* private mode */
  }
}

/**
 * Prefer manual override when still a candidate.
 * Else: device tier, then transport state, cast target, title, allowlist order.
 * `stickyId` keeps the current auto player across polls unless another candidate
 * has a strictly better transport state (avoids TV ↔ Rivendell flip-flop).
 */
export function selectNowPlaying(
  entities: HaMediaEntity[],
  opts: {
    preferredId?: string | null;
    /** Per-user preferred entity — ranks above household cast target. */
    userPreferredId?: string | null;
    allowlist?: string[] | null;
    stickyId?: string | null;
    overrideId?: string | null;
  }
): HaMediaEntity | null {
  const allow = opts.allowlist?.length ? opts.allowlist : null;
  const players = entities.filter((e) => {
    if (
      !mediaPlayerInNowPlayingPool(
        e.entity_id,
        allow,
        e.name || '',
        e.attributes?.device_class
      )
    ) {
      return false;
    }
    return isNowPlayingCandidate(e);
  });
  if (!players.length) return null;

  if (opts.overrideId) {
    const forced = players.find((e) => e.entity_id === opts.overrideId);
    if (forced) return forced;
  }

  const userPreferred = opts.userPreferredId || null;
  const preferred = opts.preferredId || 'media_player.game_room_rivendell';
  const allowIndex = (id: string) => {
    if (!allow?.length) return 0;
    const i = allow.indexOf(id);
    return i === -1 ? 999 : i;
  };

  players.sort((a, b) => {
    if (userPreferred) {
      if (a.entity_id === userPreferred && b.entity_id !== userPreferred) return -1;
      if (b.entity_id === userPreferred && a.entity_id !== userPreferred) return 1;
    }
    const tierDiff = nowPlayingDeviceTier(a) - nowPlayingDeviceTier(b);
    if (tierDiff) return tierDiff;
    const rankDiff = stateRank(b.state) - stateRank(a.state);
    if (rankDiff) return rankDiff;
    if (a.entity_id === preferred && b.entity_id !== preferred) return -1;
    if (b.entity_id === preferred && a.entity_id !== preferred) return 1;
    const aTitle = attrText(a.attributes?.media_title) ? 1 : 0;
    const bTitle = attrText(b.attributes?.media_title) ? 1 : 0;
    if (bTitle !== aTitle) return bTitle - aTitle;
    return allowIndex(a.entity_id) - allowIndex(b.entity_id);
  });

  const best = players[0] || null;
  if (!best) return null;

  const sticky = opts.stickyId
    ? players.find((e) => e.entity_id === opts.stickyId)
    : null;
  if (
    sticky &&
    nowPlayingDeviceTier(sticky) === nowPlayingDeviceTier(best) &&
    stateRank(best.state) <= stateRank(sticky.state)
  ) {
    return sticky;
  }

  return best;
}
export function mediaCapabilities(attrs?: HaMediaAttrs): NowPlayingCapabilities {
  return {
    playPause: hasMediaFeature(attrs, MediaFeature.PAUSE) || hasMediaFeature(attrs, MediaFeature.PLAY),
    stop: hasMediaFeature(attrs, MediaFeature.STOP),
    previous: hasMediaFeature(attrs, MediaFeature.PREVIOUS_TRACK),
    next: hasMediaFeature(attrs, MediaFeature.NEXT_TRACK),
    seek: hasMediaFeature(attrs, MediaFeature.SEEK),
    volume: hasMediaFeature(attrs, MediaFeature.VOLUME_SET),
    mute: hasMediaFeature(attrs, MediaFeature.VOLUME_MUTE),
    turnOn: hasMediaFeature(attrs, MediaFeature.TURN_ON),
    turnOff: hasMediaFeature(attrs, MediaFeature.TURN_OFF),
  };
}

export async function callMediaService(
  service: string,
  body: Record<string, unknown>
): Promise<void> {
  await api(`/api/ha/services/media_player/${service}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Like callMediaService, but swallows HA errors (unsupported services, already idle). */
export async function callMediaServiceSoft(
  service: string,
  body: Record<string, unknown>
): Promise<boolean> {
  try {
    await callMediaService(service, body);
    return true;
  } catch {
    return false;
  }
}
