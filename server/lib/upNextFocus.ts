/** Continuation focus for Up Next queue items (pure resolution). */

export type UpNextFocusSource = 'now_playing' | 'last_play' | 'jellyfin' | 'tmdb_new' | 'manual';

export type UpNextFocus = {
  kind: 'episode' | 'movie';
  source: UpNextFocusSource;
  label: string;
  seasonNumber?: number;
  episodeNumber?: number;
  jellyfinId?: string;
  progressPercent?: number;
};

export type JellyfinFocusHint = {
  kind: 'episode' | 'movie';
  jellyfinId: string;
  label: string;
  seasonNumber?: number;
  episodeNumber?: number;
  progressPercent?: number;
};

export type ManualProgress = {
  seasonNumber: number;
  episodeNumber: number;
};

export type LastPlayHint = {
  seasonNumber?: number;
  episodeNumber?: number;
  provider?: string | null;
  at?: string | null;
};

export type TmdbNewEpisode = {
  airDate: string;
  seasonNumber: number;
  episodeNumber: number;
  name?: string | null;
};

/** Inclusive window: aired within the last `pastDays` or airs within the next `futureDays`. */
export function isTmdbNewEpisodeWindow(
  airDateIso: string,
  nowMs = Date.now(),
  pastDays = 7,
  futureDays = 1
): boolean {
  const t = Date.parse(airDateIso.slice(0, 10));
  if (!Number.isFinite(t)) return false;
  const dayMs = 24 * 60 * 60 * 1000;
  const start = startOfUtcDay(nowMs) - pastDays * dayMs;
  const end = startOfUtcDay(nowMs) + futureDays * dayMs;
  return t >= start && t <= end;
}

function startOfUtcDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export function formatEpisodeLabel(
  seasonNumber: number,
  episodeNumber: number,
  name?: string | null
): string {
  const code = `S${seasonNumber}E${episodeNumber}`;
  const title = (name || '').trim();
  return title ? `${code} · ${title}` : code;
}

/**
 * Resolve focus in priority order:
 * 1. Now Playing / manual progress (NP sync + picker)
 * 2. Newest Up Next play
 * 3. Jellyfin NextUp
 * 4. TMDB new episode window
 */
export function resolveUpNextFocus(input: {
  mediaType: 'movie' | 'tv';
  jellyfin?: JellyfinFocusHint | null;
  /** Progress from Now Playing sync or episode picker. */
  manual?: ManualProgress | null;
  /** Last successful Play-on from Up Next. */
  lastPlay?: LastPlayHint | null;
  tmdbNew?: TmdbNewEpisode | null;
  nowMs?: number;
}): UpNextFocus | null {
  const { mediaType, jellyfin, manual, lastPlay, tmdbNew, nowMs = Date.now() } = input;

  if (mediaType === 'tv' && manual && manual.seasonNumber > 0 && manual.episodeNumber > 0) {
    return {
      kind: 'episode',
      source: 'now_playing',
      label: formatEpisodeLabel(manual.seasonNumber, manual.episodeNumber),
      seasonNumber: manual.seasonNumber,
      episodeNumber: manual.episodeNumber,
      jellyfinId: jellyfin?.kind === 'episode' ? jellyfin.jellyfinId : undefined,
    };
  }

  if (
    mediaType === 'tv' &&
    lastPlay &&
    (lastPlay.seasonNumber || 0) > 0 &&
    (lastPlay.episodeNumber || 0) > 0
  ) {
    return {
      kind: 'episode',
      source: 'last_play',
      label: formatEpisodeLabel(lastPlay.seasonNumber!, lastPlay.episodeNumber!),
      seasonNumber: lastPlay.seasonNumber,
      episodeNumber: lastPlay.episodeNumber,
      jellyfinId: jellyfin?.kind === 'episode' ? jellyfin.jellyfinId : undefined,
    };
  }

  if (jellyfin) {
    return {
      kind: jellyfin.kind,
      source: 'jellyfin',
      label: jellyfin.label,
      seasonNumber: jellyfin.seasonNumber,
      episodeNumber: jellyfin.episodeNumber,
      jellyfinId: jellyfin.jellyfinId,
      progressPercent: jellyfin.progressPercent,
    };
  }

  if (
    mediaType === 'tv' &&
    tmdbNew &&
    tmdbNew.seasonNumber > 0 &&
    tmdbNew.episodeNumber > 0 &&
    isTmdbNewEpisodeWindow(tmdbNew.airDate, nowMs)
  ) {
    return {
      kind: 'episode',
      source: 'tmdb_new',
      label: formatEpisodeLabel(tmdbNew.seasonNumber, tmdbNew.episodeNumber, tmdbNew.name),
      seasonNumber: tmdbNew.seasonNumber,
      episodeNumber: tmdbNew.episodeNumber,
    };
  }

  return null;
}
