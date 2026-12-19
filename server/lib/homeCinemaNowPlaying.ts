/**
 * Pull Home Cinema active playback sessions (native + music + games + cast) into NP.
 * Prefer /api/now-playing/sessions (`active` flag); fall back to /api/cast/session.
 *
 * Server is source of truth — touchscreen does not detect Flutter app state.
 */
import { config } from '../config.js';
import { upstreamJson } from './http.js';
import {
  entityFromExternalNowPlaying,
  getExternalNowPlaying,
  noteHomeCinemaIdleFromPoll,
  setExternalNowPlaying,
  type ExternalNowPlayingContentType,
  type ExternalNowPlayingEntity,
} from './externalNowPlaying.js';

type CinemaPlaybackSession = {
  sessionId?: string;
  clientId?: string;
  deviceName?: string;
  client?: string;
  title?: string | null;
  subtitle?: string | null;
  posterUrl?: string | null;
  positionSec?: number | null;
  durationSec?: number | null;
  positionMeasuredAt?: string | null;
  measuredAt?: string | null;
  paused?: boolean;
  playing?: boolean;
  path?: string;
  root?: number;
  contentType?: string;
  updatedAt?: string;
  seriesTitle?: string | null;
  episodeTitle?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  overview?: string | null;
  episodeOverview?: string | null;
  year?: number | null;
  tmdbId?: number | null;
  tvdbId?: string | null;
  imdbId?: string | null;
  backdropUrl?: string | null;
  logoUrl?: string | null;
  episodeStillUrl?: string | null;
  genres?: string[] | null;
  rating?: number | null;
  tagline?: string | null;
};

type CinemaProgressEntry = {
  root?: number;
  path?: string;
  positionSec?: number | null;
  durationSec?: number | null;
  completed?: boolean | null;
  updatedAt?: string;
};

/** Recent unique progress is treated as live; bulk Jellyfin imports share one timestamp. */
const LIVE_PROGRESS_MS = 90_000;
const MIN_LIVE_POSITION_SEC = 8;
/**
 * Home Cinema freezes `updatedAt` on pause but keeps extrapolating PositionTicks
 * with IsPaused=false. After this age, treat as paused and undo the fake advance.
 */
const STALE_SESSION_UPDATE_MS = 2500;

type CinemaCastSession = {
  sessionId?: string;
  title?: string;
  subtitle?: string;
  posterUrl?: string | null;
  state?: string;
  positionSec?: number | null;
  durationSec?: number | null;
  fileDurationSec?: number | null;
  path?: string;
  root?: number;
};

/** Show/movie title from a library relative path (`Show/Season/S01E02.mkv`). */
export function titleFromLibraryPath(pathStr: string): string {
  const parts = (pathStr || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length) return '';
  const file = parts[parts.length - 1] || '';
  const se = file.match(/s(\d{1,2})e(\d{1,3})/i);
  if (se && parts.length >= 2) return parts[0];
  const folder = parts[0] || '';
  return folder.replace(/\.[^.]+$/, '') || folder;
}

function progressOpen(e: CinemaProgressEntry): boolean {
  if (e.completed === true) return false;
  const path = (e.path || '').trim();
  if (!path) return false;
  return (e.positionSec ?? 0) >= MIN_LIVE_POSITION_SEC;
}

export function pickLiveProgress(
  entries: CinemaProgressEntry[],
  nowMs = Date.now()
): CinemaProgressEntry | null {
  const open = entries.filter((e) => {
    if (!progressOpen(e)) return false;
    const at = Date.parse(e.updatedAt || '');
    return Number.isFinite(at) && nowMs - at <= LIVE_PROGRESS_MS;
  });
  if (!open.length) return null;
  const byTs = new Map<string, CinemaProgressEntry[]>();
  for (const e of open) {
    const key = e.updatedAt || '';
    const list = byTs.get(key) || [];
    list.push(e);
    byTs.set(key, list);
  }
  const unique = open.filter((e) => (byTs.get(e.updatedAt || '') || []).length === 1);
  unique.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return unique[0] ?? null;
}

function emptyFeed(): HomeCinemaNowPlayingFeed {
  return {
    active: false,
    state: 'idle',
    deviceName: 'Home Cinema',
    remainingSec: null,
    PlayState: { IsPaused: true, PositionTicks: null },
    NowPlayingItem: null,
  };
}

function feedIsLive(feed: HomeCinemaNowPlayingFeed): boolean {
  const state = (feed.state || '').toLowerCase();
  return (
    feed.active === true ||
    state === 'playing' ||
    state === 'paused' ||
    state === 'ending'
  );
}

function inferContentType(
  pathStr: string,
  subtitle?: string | null,
  explicit?: string | null
): ExternalNowPlayingContentType {
  const e = (explicit || '').toLowerCase();
  if (e === 'movie' || e === 'tv' || e === 'video' || e === 'music' || e === 'game') {
    return e;
  }
  const blob = `${pathStr || ''} ${subtitle || ''}`.toLowerCase();
  if (/^steam:|\/games?\//.test(blob)) return 'game';
  if (/\/music\//.test(blob)) return 'music';
  if (/s\d{1,2}e\d{1,3}|season|episode|\/tv|tv shows/.test(blob)) return 'tv';
  if (/\/movies?\/|\.mkv|\.mp4/.test(blob) && !/s\d{1,2}e\d{1,3}/.test(blob)) return 'movie';
  return subtitle ? 'tv' : 'movie';
}

function isActiveCastState(state: string | undefined): boolean {
  const s = (state || '').toLowerCase();
  return s === 'playing' || s === 'paused' || s === 'buffering' || s === 'preparing' || s === 'ready';
}

function tier(s: CinemaPlaybackSession): number {
  const ct = (s.contentType || '').toLowerCase();
  if (ct === 'movie' || ct === 'tv' || ct === 'video') return 0;
  if (ct === 'music') return 1;
  if (ct === 'game') return 2;
  return 3;
}

function sessionLooksLive(
  s: CinemaPlaybackSession,
  opts?: { payloadActive?: boolean }
): boolean {
  if (s.playing === false) return false;
  if (s.playing === true) return true;
  const titled = Boolean((s.title || '').trim() || (s.path || '').trim());
  if (!titled) return false;
  if (s.paused === true) return true;
  const explicit = (s.contentType || '').toLowerCase();
  if (explicit === 'movie' || explicit === 'tv' || explicit === 'video') return true;
  if (s.path && /s\d{1,2}e\d{1,3}|\/tv|tv shows|\/movies?\/|\.mkv|\.mp4|\.m4v/i.test(s.path)) {
    return true;
  }
  if (s.positionSec != null) return true;
  if (opts?.payloadActive) return true;
  return false;
}

function pickBestSession(
  sessions: CinemaPlaybackSession[],
  opts?: { payloadActive?: boolean }
): CinemaPlaybackSession | null {
  const withSignal = sessions.filter((s) => sessionLooksLive(s, opts));
  if (!withSignal.length) return null;
  const sorted = [...withSignal].sort((a, b) => {
    const td = tier(a) - tier(b);
    if (td !== 0) return td;
    const ap = a.paused ? 1 : 0;
    const bp = b.paused ? 1 : 0;
    if (ap !== bp) return ap - bp;
    return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  });
  return sorted[0] ?? null;
}

export { pickBestSession, sessionLooksLive };

/**
 * Correct HC playhead when `updatedAt` is stale: NAS often leaves IsPaused false
 * and keeps ticking PositionTicks from the pause point.
 */
export function correctStaleHomeCinemaPlayhead(
  reportedPos: number | null,
  updatedAt: string | null | undefined,
  explicitlyPaused: boolean,
  nowMs = Date.now()
): { paused: boolean; positionSec: number | null; positionMeasuredAt: string | null } {
  const at = typeof updatedAt === 'string' && updatedAt.trim() ? updatedAt.trim() : null;
  const ts = at ? Date.parse(at) : NaN;
  if (explicitlyPaused) {
    return {
      paused: true,
      positionSec: reportedPos,
      positionMeasuredAt: at || null,
    };
  }
  if (!at || !Number.isFinite(ts)) {
    return {
      paused: false,
      positionSec: reportedPos,
      positionMeasuredAt: null,
    };
  }
  const ageMs = nowMs - ts;
  if (ageMs < STALE_SESSION_UPDATE_MS) {
    return {
      paused: false,
      positionSec: reportedPos,
      positionMeasuredAt: null,
    };
  }
  const ageSec = ageMs / 1000;
  let positionSec = reportedPos;
  // Extrapolated reports sit near pausePos+age; frozen reports stay near pausePos.
  if (
    reportedPos != null &&
    Number.isFinite(reportedPos) &&
    reportedPos >= ageSec * 0.85
  ) {
    positionSec = Math.max(0, reportedPos - ageSec);
  }
  return {
    paused: true,
    positionSec,
    positionMeasuredAt: at,
  };
}

function applySession(session: CinemaPlaybackSession): void {
  const contentType = inferContentType(
    session.path || '',
    session.subtitle,
    session.contentType
  );
  const corrected = correctStaleHomeCinemaPlayhead(
    session.positionSec ?? null,
    session.updatedAt,
    Boolean(session.paused)
  );
  const measured =
    corrected.positionMeasuredAt ||
    (corrected.paused
      ? session.updatedAt || null
      : session.positionMeasuredAt || session.measuredAt || session.updatedAt || null);
  setExternalNowPlaying({
    source: 'home_cinema',
    playing: true,
    active: true,
    paused: corrected.paused,
    title: session.title || null,
    subtitle: session.subtitle || null,
    posterUrl: session.posterUrl || null,
    positionSec: corrected.positionSec,
    durationSec: session.durationSec ?? null,
    positionMeasuredAt: measured,
    sessionId: session.sessionId || session.clientId || null,
    path: session.path || null,
    root: typeof session.root === 'number' ? session.root : null,
    deviceName: (session.deviceName || '').trim() || 'Home Cinema',
    contentType,
    seriesTitle: session.seriesTitle ?? null,
    episodeTitle: session.episodeTitle ?? null,
    seasonNumber: session.seasonNumber ?? null,
    episodeNumber: session.episodeNumber ?? null,
    overview: session.overview ?? null,
    episodeOverview: session.episodeOverview ?? null,
    year: session.year ?? null,
    tmdbId: session.tmdbId ?? null,
    tvdbId: session.tvdbId ?? null,
    imdbId: session.imdbId ?? null,
    backdropUrl: session.backdropUrl ?? null,
    logoUrl: session.logoUrl ?? null,
    episodeStillUrl: session.episodeStillUrl ?? null,
    genres: session.genres ?? null,
    rating: session.rating ?? null,
    tagline: session.tagline ?? null,
  });
}

async function tryCastSession(): Promise<boolean> {
  const r = await upstreamJson(`${config.cinema.url}/api/cast/session`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!r.ok) return false;
  const session = (r.data as { session?: CinemaCastSession | null })?.session;
  if (!session || !isActiveCastState(session.state)) {
    return false;
  }
  applySession({
    sessionId: session.sessionId,
    deviceName: 'Home Cinema Cast',
    client: 'cast',
    title: session.title,
    subtitle: session.subtitle,
    posterUrl: session.posterUrl,
    positionSec: session.positionSec,
    durationSec: session.fileDurationSec ?? session.durationSec,
    paused: (session.state || '').toLowerCase() === 'paused',
    playing: true,
    path: session.path,
    root: session.root,
    contentType: inferContentType(session.path || '', session.subtitle),
  });
  return true;
}

function cinemaEntity(includeIdle = true): ExternalNowPlayingEntity | null {
  return entityFromExternalNowPlaying(undefined, { includeIdle });
}

export type HomeCinemaNowPlayingFeed = {
  active?: boolean;
  state?: 'playing' | 'paused' | 'ending' | 'idle';
  deviceName?: string;
  sessionId?: string | null;
  path?: string | null;
  root?: number | null;
  remainingSec?: number | null;
  PlayState?: { IsPaused?: boolean; PositionTicks?: number | null };
  NowPlayingItem?: {
    Id?: string;
    Type?: string;
    Name?: string;
    SeriesName?: string | null;
    Album?: string | null;
    AlbumArtist?: string | null;
    ParentIndexNumber?: number | null;
    IndexNumber?: number | null;
    ProductionYear?: number | null;
    Overview?: string | null;
    RunTimeTicks?: number | null;
    ImageUrl?: string | null;
    BackdropUrl?: string | null;
    LogoUrl?: string | null;
    EpisodeStillUrl?: string | null;
    Genres?: string[] | null;
    CommunityRating?: number | null;
    Tagline?: string | null;
    ProviderIds?: { Tmdb?: string; Tvdb?: string; Imdb?: string };
  } | null;
};

let lastCinemaFeed: HomeCinemaNowPlayingFeed | null = null;

export function peekHomeCinemaFeed(): HomeCinemaNowPlayingFeed | null {
  return lastCinemaFeed;
}

function contentTypeFromItem(type: string | undefined): ExternalNowPlayingContentType {
  const t = (type || '').toLowerCase();
  if (t === 'episode') return 'tv';
  if (t === 'movie') return 'movie';
  if (t === 'audio') return 'music';
  if (t === 'game') return 'game';
  return 'video';
}

export function applyCinemaFeed(feed: HomeCinemaNowPlayingFeed): boolean {
  const live = feedIsLive(feed);
  if (!live) {
    lastCinemaFeed = emptyFeed();
    noteHomeCinemaIdleFromPoll();
    return false;
  }
  lastCinemaFeed = feed;
  const item = feed.NowPlayingItem;
  const pathTitle = titleFromLibraryPath(feed.path || '');
  if (!item?.Name && !item?.SeriesName && !pathTitle) {
    lastCinemaFeed = emptyFeed();
    noteHomeCinemaIdleFromPoll();
    return false;
  }
  const isEpisode =
    (item?.Type || '').toLowerCase() === 'episode' || /s\d{1,2}e\d{1,3}/i.test(feed.path || '');
  const pathSe = (feed.path || '').match(/s(\d{1,2})e(\d{1,3})/i);
  const pathSeason = pathSe ? Number(pathSe[1]) : null;
  const pathEpisode = pathSe ? Number(pathSe[2]) : null;
  const catalogMismatch =
    pathEpisode != null && item?.IndexNumber != null && pathEpisode !== item.IndexNumber;
  const season = pathSeason ?? item?.ParentIndexNumber ?? null;
  const episode = pathEpisode ?? item?.IndexNumber ?? null;
  const se =
    season != null && episode != null
      ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
      : '';
  const episodeName = isEpisode
    ? catalogMismatch
      ? ''
      : (item?.Name || '').trim()
    : '';
  const subtitle = isEpisode
    ? [se, episodeName].filter(Boolean).join(' · ') || null
    : item?.AlbumArtist && item?.Album
      ? `${item.AlbumArtist} · ${item.Album}`
      : item?.AlbumArtist || item?.Album || null;
  const posTicks = feed.PlayState?.PositionTicks;
  const durTicks = item?.RunTimeTicks;
  const measuredAt = new Date().toISOString();
  const seriesTitle = (item?.SeriesName || '').trim() || (isEpisode ? pathTitle : '') || null;
  const itemName = catalogMismatch
    ? pathTitle || 'Home Cinema'
    : (item?.Name || '').trim() || pathTitle || 'Home Cinema';
  setExternalNowPlaying({
    source: 'home_cinema',
    playing: true,
    paused: feed.state === 'paused' || Boolean(feed.PlayState?.IsPaused),
    title: (isEpisode ? seriesTitle || itemName : itemName) || null,
    subtitle,
    posterUrl: item?.ImageUrl || null,
    positionSec: typeof posTicks === 'number' && posTicks > 0 ? posTicks / 10_000_000 : null,
    durationSec: typeof durTicks === 'number' ? durTicks / 10_000_000 : null,
    positionMeasuredAt: measuredAt,
    sessionId: feed.sessionId || null,
    path: feed.path || null,
    root: typeof feed.root === 'number' ? feed.root : null,
    deviceName: feed.deviceName || 'Home Cinema',
    contentType: contentTypeFromItem(item?.Type),
    seriesTitle,
    episodeTitle: isEpisode && !catalogMismatch ? item?.Name || null : null,
    seasonNumber: season,
    episodeNumber: episode,
    overview: catalogMismatch ? null : item?.Overview || null,
    episodeOverview: isEpisode && !catalogMismatch ? item?.Overview || null : null,
    year: item?.ProductionYear ?? null,
    tmdbId: (() => {
      const n = Number(item?.ProviderIds?.Tmdb);
      return Number.isFinite(n) && n > 0 ? n : null;
    })(),
    tvdbId: item?.ProviderIds?.Tvdb || null,
    imdbId: item?.ProviderIds?.Imdb || null,
    backdropUrl: item?.BackdropUrl || null,
    logoUrl: item?.LogoUrl || null,
    episodeStillUrl: catalogMismatch ? null : item?.EpisodeStillUrl || null,
    genres: item?.Genres || null,
    rating: item?.CommunityRating ?? null,
    tagline: item?.Tagline || null,
  });
  return true;
}

async function fetchCinemaFeed(): Promise<HomeCinemaNowPlayingFeed | null> {
  const r = await upstreamJson(`${config.cinema.url}/api/now-playing`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as HomeCinemaNowPlayingFeed;
}

async function tryCinemaFeed(): Promise<boolean> {
  const feed = await fetchCinemaFeed();
  if (!feed) return false;
  if (!feed.NowPlayingItem && feed.state == null && feed.active == null) return false;
  return applyCinemaFeed(feed);
}

export type HomeCinemaRefreshResult = {
  entity: ExternalNowPlayingEntity | null;
  feed: HomeCinemaNowPlayingFeed;
};

/** Refresh external NP from Home Cinema feed / sessions API (best-effort). */
export async function refreshHomeCinemaNowPlaying(): Promise<ExternalNowPlayingEntity | null> {
  const result = await refreshHomeCinemaNowPlayingFull();
  return result.entity;
}

export async function refreshHomeCinemaNowPlayingFull(): Promise<HomeCinemaRefreshResult> {
  if (!config.cinema.url) {
    return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
  }
  try {
    if (await tryCinemaFeed()) {
      return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
    }

    const sessionsRes = await upstreamJson(`${config.cinema.url}/api/now-playing/sessions`, {
      signal: AbortSignal.timeout(4000),
    });
    if (sessionsRes.ok) {
      const data = sessionsRes.data as {
        active?: boolean;
        sessions?: CinemaPlaybackSession[];
        feed?: HomeCinemaNowPlayingFeed;
      };
      if (data?.feed && applyCinemaFeed(data.feed)) {
        return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
      }
      const sessions = (data?.sessions ?? []) as CinemaPlaybackSession[];
      const best = pickBestSession(sessions, { payloadActive: data?.active === true });
      if (best) {
        applySession(best);
        lastCinemaFeed = data?.feed && feedIsLive(data.feed) ? data.feed : lastCinemaFeed ?? emptyFeed();
        return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
      }
      if (await tryCastSession()) {
        return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
      }
      noteHomeCinemaIdleFromPoll();
      return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
    }

    if (await tryCastSession()) {
      return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
    }
    noteHomeCinemaIdleFromPoll();
  } catch {
    /* keep prior snapshot */
  }
  return { entity: cinemaEntity(true), feed: lastCinemaFeed ?? emptyFeed() };
}
