/**
 * Push-based Now Playing snapshots from peers (Home Cinema on the NAS).
 * Authenticated via DATA_SYNC_SECRET / NP_NOTIFY_SECRET on /api/internal/now-playing.
 *
 * Position clock: prefer HC `positionMeasuredAt` (when the position was measured /
 * live-extrapolated on the NAS). Never stamp receive-time over a stale positionSec
 * — that causes client estimatedMediaPosition to sawtooth rewind every poll.
 */

export type ExternalNowPlayingContentType =
  | 'movie'
  | 'tv'
  | 'video'
  | 'music'
  | 'game';

export type ExternalNowPlayingSnapshot = {
  source: 'home_cinema';
  /** True while Home Cinema reports an active session. */
  playing: boolean;
  /** Explicit activity flag from HC (`active`); mirrors `playing` when set. */
  active?: boolean;
  paused?: boolean;
  title?: string | null;
  subtitle?: string | null;
  posterUrl?: string | null;
  positionSec?: number | null;
  durationSec?: number | null;
  /** When positionSec was measured (HC); used as media_position_updated_at. */
  positionMeasuredAt?: string | null;
  sessionId?: string | null;
  path?: string | null;
  root?: number | null;
  deviceName?: string | null;
  contentType?: ExternalNowPlayingContentType | null;
  jellyfinItemId?: string | null;
  /** Catalog enrichment from home_cinema_server. */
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
  /** Last successful snapshot write on this host (staleness / grace). */
  at: string;
};

export type ExternalNowPlayingEntity = {
  entity_id: string;
  state: string;
  name: string;
  domain: 'media_player';
  attributes: Record<string, unknown>;
};

/** Stable Smart Home / NP id — sessionId is kept as `hc_session_id`. */
export const HOME_CINEMA_ENTITY_ID = 'home_cinema:htpc';
/** Align with Home Cinema media TTL (15m) + poll/notify slack. */
const STALE_MS = 16 * 60_000;
/** Ignore noisy rewinds smaller than this (seconds) for the same session. */
const MONOTONIC_SLOP_SEC = 8;

let snapshot: ExternalNowPlayingSnapshot | null = null;
/** When poll last saw empty sessions; clear only after grace (unless explicit idle). */
let idleSinceMs: number | null = null;
export const IDLE_CLEAR_GRACE_MS = 25_000;

function normalizeContentType(
  input: unknown
): ExternalNowPlayingContentType | null {
  if (input === 'movie' || input === 'tv' || input === 'video' || input === 'music' || input === 'game') {
    return input;
  }
  return null;
}

function optString(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function optNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function optStringList(v: unknown): string[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out = v.map((x) => String(x).trim()).filter(Boolean);
  return out.length ? out : null;
}

/**
 * Choose position + measuredAt so tiny sample rewinds don't reset the client
 * clock. Compare against the last stored sample (not an extrapolated estimate),
 * so sparse notify/poll updates still advance. Large backward deltas are seeks.
 */
function mergePosition(
  prev: ExternalNowPlayingSnapshot | null,
  nextPos: number | null,
  nextMeasuredAt: string | null,
  nextSessionId: string | null,
  paused: boolean,
  nextPath?: string | null
): { positionSec: number | null; positionMeasuredAt: string | null } {
  const measuredAt =
    nextMeasuredAt ||
    (nextPos != null ? new Date().toISOString() : null);
  const pathChanged = Boolean(
    nextPath && prev?.path && nextPath !== prev.path
  );

  if (nextPos == null || !Number.isFinite(nextPos)) {
    if (pathChanged) {
      return { positionSec: null, positionMeasuredAt: measuredAt };
    }
    return {
      positionSec: prev?.sessionId === nextSessionId ? (prev.positionSec ?? null) : null,
      positionMeasuredAt:
        prev?.sessionId === nextSessionId
          ? (prev.positionMeasuredAt ?? prev.at)
          : measuredAt,
    };
  }

  const pos = Math.max(0, nextPos);
  if (pathChanged) {
    return { positionSec: pos, positionMeasuredAt: measuredAt };
  }
  if (
    pos < 1 &&
    prev?.playing &&
    prev.sessionId === nextSessionId &&
    prev.positionSec != null &&
    prev.positionSec >= 1
  ) {
    /* libVLC collapsed 0:00 sample — keep the last real playhead. */
    return {
      positionSec: prev.positionSec,
      positionMeasuredAt: prev.positionMeasuredAt ?? prev.at,
    };
  }
  if (paused || prev?.paused) {
    const unchanged =
      prev?.positionSec != null && Math.abs(prev.positionSec - pos) <= 0.75;
    return {
      positionSec: pos,
      // Freeze the client extrapolation clock while paused.
      positionMeasuredAt:
        unchanged && prev?.positionMeasuredAt
          ? prev.positionMeasuredAt
          : measuredAt || prev?.positionMeasuredAt || null,
    };
  }
  if (!prev?.playing || prev.sessionId !== nextSessionId || prev.positionSec == null) {
    return { positionSec: pos, positionMeasuredAt: measuredAt };
  }

  const rewind = prev.positionSec - pos;
  if (rewind > 0 && rewind <= MONOTONIC_SLOP_SEC) {
    return {
      positionSec: prev.positionSec,
      positionMeasuredAt: prev.positionMeasuredAt ?? prev.at,
    };
  }

  return { positionSec: pos, positionMeasuredAt: measuredAt };
}

export function getExternalNowPlaying(): ExternalNowPlayingSnapshot | null {
  if (!snapshot) return null;
  if (!snapshot.playing) return null;
  const at = Date.parse(snapshot.at);
  if (Number.isFinite(at) && Date.now() - at > STALE_MS) return null;
  return snapshot;
}

/** Last snapshot including idle — for the persistent Smart Home card. */
export function peekExternalNowPlaying(): ExternalNowPlayingSnapshot | null {
  return snapshot;
}

function inferLiveFromMedia(
  input: Partial<ExternalNowPlayingSnapshot>
): boolean {
  const title = typeof input.title === 'string' && input.title.trim();
  const path = typeof input.path === 'string' && input.path.trim();
  const ct = typeof input.contentType === 'string' ? input.contentType.toLowerCase() : '';
  if (input.paused === true && (title || path)) return true;
  if (
    (title || path) &&
    (ct === 'tv' || ct === 'movie' || ct === 'video' || ct === 'music' || ct === 'game')
  ) {
    return true;
  }
  if (typeof input.positionSec === 'number' && Number.isFinite(input.positionSec)) return true;
  return false;
}

export function setExternalNowPlaying(
  input: Partial<ExternalNowPlayingSnapshot> & {
    source?: string;
    /** Force clear without grace (explicit notify idle). */
    explicitIdle?: boolean;
  }
): ExternalNowPlayingSnapshot | null {
  const source = 'home_cinema';
  const playing =
    input.active === false || input.playing === false
      ? false
      : Boolean(input.playing ?? input.active) || inferLiveFromMedia(input);
  if (!playing) {
    idleSinceMs = null;
    const lastTitle =
      optString(input.title) ||
      optString(input.seriesTitle) ||
      snapshot?.seriesTitle ||
      snapshot?.title ||
      null;
    snapshot = {
      source,
      playing: false,
      active: false,
      at: new Date().toISOString(),
      sessionId: input.sessionId ?? snapshot?.sessionId ?? null,
      title: lastTitle,
      deviceName:
        (typeof input.deviceName === 'string' && input.deviceName.trim()) ||
        snapshot?.deviceName ||
        'Home Cinema',
    };
    return snapshot;
  }

  idleSinceMs = null;
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  const sessionId =
    typeof input.sessionId === 'string' ? input.sessionId : input.sessionId ?? null;
  let paused = Boolean(input.paused);
  const incomingPos =
    typeof input.positionSec === 'number' && Number.isFinite(input.positionSec)
      ? Math.max(0, input.positionSec)
      : null;
  // Poll can briefly report playing after a real pause while the playhead is still
  // frozen — keep paused until position advances (resume / seek).
  if (
    snapshot?.paused &&
    !paused &&
    snapshot.sessionId === sessionId &&
    incomingPos != null &&
    snapshot.positionSec != null &&
    Math.abs(incomingPos - snapshot.positionSec) <= 0.75
  ) {
    paused = true;
  }
  // Home Cinema often omits IsPaused on pause; a frozen sample after ≥1.5s means paused.
  if (
    !paused &&
    snapshot?.playing &&
    !snapshot.paused &&
    snapshot.sessionId === sessionId &&
    incomingPos != null &&
    snapshot.positionSec != null &&
    Math.abs(incomingPos - snapshot.positionSec) <= 0.75
  ) {
    const prevAt = Date.parse(snapshot.at);
    if (Number.isFinite(prevAt) && Date.now() - prevAt >= 1500) {
      paused = true;
    }
  }
  const incomingMeasured =
    optString(input.positionMeasuredAt) ||
    (typeof (input as { updatedAt?: unknown }).updatedAt === 'string'
      ? optString((input as { updatedAt?: string }).updatedAt)
      : null);

  const merged = mergePosition(
    snapshot?.playing ? snapshot : null,
    incomingPos,
    incomingMeasured,
    sessionId,
    paused,
    typeof input.path === 'string' ? input.path : null
  );

  const nowIso = new Date().toISOString();
  snapshot = {
    source,
    playing: true,
    active: true,
    paused,
    title: title || input.title || null,
    subtitle: typeof input.subtitle === 'string' ? input.subtitle : input.subtitle ?? null,
    posterUrl: typeof input.posterUrl === 'string' ? input.posterUrl : input.posterUrl ?? null,
    positionSec: merged.positionSec,
    durationSec:
      typeof input.durationSec === 'number' && Number.isFinite(input.durationSec) && input.durationSec > 0
        ? input.durationSec
        : null,
    positionMeasuredAt: merged.positionMeasuredAt,
    sessionId,
    path: typeof input.path === 'string' ? input.path : input.path ?? null,
    root: typeof input.root === 'number' && Number.isFinite(input.root) ? input.root : null,
    deviceName:
      typeof input.deviceName === 'string' && input.deviceName.trim()
        ? input.deviceName.trim()
        : 'Home Cinema',
    contentType: normalizeContentType(input.contentType),
    jellyfinItemId:
      typeof input.jellyfinItemId === 'string' ? input.jellyfinItemId : input.jellyfinItemId ?? null,
    seriesTitle: optString(input.seriesTitle),
    episodeTitle: optString(input.episodeTitle),
    seasonNumber: optNumber(input.seasonNumber),
    episodeNumber: optNumber(input.episodeNumber),
    overview: optString(input.overview),
    episodeOverview: optString(input.episodeOverview),
    year: optNumber(input.year),
    tmdbId: optNumber(input.tmdbId),
    tvdbId: optString(input.tvdbId),
    imdbId: optString(input.imdbId),
    backdropUrl: optString(input.backdropUrl),
    logoUrl: optString(input.logoUrl),
    episodeStillUrl: optString(input.episodeStillUrl),
    genres: optStringList(input.genres),
    rating: optNumber(input.rating),
    tagline: optString(input.tagline),
    at: nowIso,
  };
  return snapshot;
}

/**
 * Poll saw no sessions. Clear only after grace, unless force (explicit notify idle).
 * Returns true if cleared.
 */
export function noteHomeCinemaIdleFromPoll(opts?: {
  force?: boolean;
  sessionId?: string | null;
}): boolean {
  if (opts?.force) {
    setExternalNowPlaying({
      source: 'home_cinema',
      playing: false,
      active: false,
      sessionId: opts.sessionId ?? null,
    });
    return true;
  }
  if (!snapshot?.playing) {
    idleSinceMs = null;
    return false;
  }
  const now = Date.now();
  if (idleSinceMs == null) idleSinceMs = now;
  if (now - idleSinceMs < IDLE_CLEAR_GRACE_MS) {
    // Keep showing prior snapshot; bump `at` so STALE_MS doesn't hide it mid-grace.
    snapshot = { ...snapshot, at: new Date().toISOString() };
    return false;
  }
  setExternalNowPlaying({
    source: 'home_cinema',
    playing: false,
    active: false,
    sessionId: opts?.sessionId ?? snapshot.sessionId ?? null,
  });
  return true;
}

export function clearExternalNowPlaying(): void {
  snapshot = null;
  idleSinceMs = null;
}

export function idleHomeCinemaEntity(
  snap: ExternalNowPlayingSnapshot | null = snapshot
): ExternalNowPlayingEntity {
  const device = (snap?.deviceName || 'Home Cinema').trim() || 'Home Cinema';
  const isTv = snap?.contentType === 'tv' || Boolean(snap?.seriesTitle && snap?.seasonNumber != null);
  const title = (snap?.seriesTitle || snap?.title || '').trim() || undefined;
  const picture = snap?.posterUrl || snap?.episodeStillUrl || snap?.backdropUrl || undefined;
  return {
    entity_id: HOME_CINEMA_ENTITY_ID,
    state: 'idle',
    name: device,
    domain: 'media_player',
    attributes: {
      friendly_name: device,
      app_name: 'Home Cinema',
      app_id: 'home_cinema',
      source: 'Home Cinema',
      device_class: 'tv',
      media_content_type: isTv ? 'tvshow' : snap?.contentType || undefined,
      entity_picture: picture,
      hc_last_title: title,
      hc_session_id: snap?.sessionId || undefined,
      hc_overview: snap?.overview || undefined,
      hc_episode_overview: snap?.episodeOverview || undefined,
      hc_year: snap?.year ?? undefined,
      hc_tmdb_id: snap?.tmdbId ?? undefined,
      hc_poster_url: snap?.posterUrl || undefined,
      hc_backdrop_url: snap?.backdropUrl || undefined,
      hc_logo_url: snap?.logoUrl || undefined,
      hc_episode_still_url: snap?.episodeStillUrl || undefined,
      hc_genres: snap?.genres || undefined,
      hc_path: snap?.path || undefined,
      hc_root: snap?.root ?? undefined,
    },
  };
}

/** Synthetic HA-shaped entity for NP selection / Smart Home media list. */
export function entityFromExternalNowPlaying(
  snap: ExternalNowPlayingSnapshot | null = getExternalNowPlaying(),
  opts?: { includeIdle?: boolean }
): ExternalNowPlayingEntity | null {
  const live = snap?.playing ? snap : getExternalNowPlaying();
  if (!live?.playing) {
    return opts?.includeIdle ? idleHomeCinemaEntity(snap || snapshot) : null;
  }
  const device = (live.deviceName || 'Home Cinema').trim() || 'Home Cinema';
  const isTv = live.contentType === 'tv' || Boolean(live.seriesTitle && live.seasonNumber != null);
  const isMusic = live.contentType === 'music';
  const isGame = live.contentType === 'game';
  const seriesHint =
    (live.seriesTitle || '').trim() ||
    (isTv && live.subtitle ? live.title : null) ||
    null;
  const title = seriesHint || live.title || device;
  const mediaContentType =
    isTv ? 'tvshow' : isMusic ? 'music' : isGame ? 'game' : live.contentType || 'movie';

  let mediaArtist: string | undefined;
  let mediaAlbum: string | undefined;
  if (isMusic && live.subtitle) {
    const parts = live.subtitle.split(' · ').map((s) => s.trim()).filter(Boolean);
    mediaArtist = parts[0];
    mediaAlbum = parts[1];
  }

  const picture =
    (isTv ? live.episodeStillUrl : null) ||
    live.posterUrl ||
    live.backdropUrl ||
    undefined;

  const positionUpdatedAt = live.positionMeasuredAt || live.at;
  const remaining =
    live.durationSec != null && live.positionSec != null && live.durationSec > 0
      ? Math.max(0, live.durationSec - live.positionSec)
      : null;
  const ending = remaining != null && remaining <= 120 && !live.paused;

  return {
    entity_id: HOME_CINEMA_ENTITY_ID,
    state: live.paused ? 'paused' : 'playing',
    name: device,
    domain: 'media_player',
    attributes: {
      friendly_name: device,
      media_title: title,
      media_series_title: seriesHint || undefined,
      media_artist: mediaArtist,
      media_album_name: mediaAlbum,
      media_season: live.seasonNumber ?? undefined,
      media_episode: live.episodeNumber ?? undefined,
      media_episode_title: live.episodeTitle || undefined,
      media_content_id:
        live.jellyfinItemId ||
        (live.tmdbId != null ? `tmdb:${live.tmdbId}` : null) ||
        live.imdbId ||
        live.path ||
        live.sessionId ||
        undefined,
      media_content_type: mediaContentType,
      media_position: live.positionSec ?? undefined,
      media_duration: live.durationSec ?? undefined,
      media_position_updated_at: positionUpdatedAt,
      entity_picture: picture,
      app_name: isGame ? 'Home Cinema Games' : 'Home Cinema',
      app_id: isGame ? 'home_cinema_games' : 'home_cinema',
      source: isGame ? 'Home Cinema Games' : 'Home Cinema',
      device_class: 'tv',
      hc_session_id: live.sessionId || undefined,
      hc_overview: live.overview || undefined,
      hc_episode_overview: live.episodeOverview || undefined,
      hc_year: live.year ?? undefined,
      hc_tmdb_id: live.tmdbId ?? undefined,
      hc_tvdb_id: live.tvdbId || undefined,
      hc_imdb_id: live.imdbId || undefined,
      hc_backdrop_url: live.backdropUrl || undefined,
      hc_logo_url: live.logoUrl || undefined,
      hc_episode_still_url: live.episodeStillUrl || undefined,
      hc_poster_url: live.posterUrl || undefined,
      hc_genres: live.genres || undefined,
      hc_rating: live.rating ?? undefined,
      hc_tagline: live.tagline || undefined,
      hc_path: live.path || undefined,
      hc_root: live.root ?? undefined,
      hc_ending: ending || undefined,
      hc_remaining_sec: remaining ?? undefined,
    },
  };
}

/** Test helper */
export function _resetExternalNowPlayingForTest(): void {
  snapshot = null;
  idleSinceMs = null;
}
