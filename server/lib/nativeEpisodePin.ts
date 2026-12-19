/**
 * Native-app Now Playing pin: keep identity stable mid-episode; re-stick only on
 * episode-change events (fingerprint / S/E flip / binge gap).
 */
import type { Override } from './nowPlayingCorrections.js';

export const NATIVE_BINGE_GAP_MS = 90_000;
/** Silent latch + near-end prompt window (~2 minutes remaining). */
export const NATIVE_NEAR_END_REMAINING_S = 120;
export const NATIVE_NEAR_END_RATIO = 0.92;

export type NativePinQuery = {
  title?: string | null;
  seriesTitle?: string | null;
  season?: number | null;
  episode?: number | null;
  mediaContentId?: string | null;
  appName?: string | null;
  /** Synthetic session iterator — see nativeAppPresence.ts. */
  presenceGeneration?: number | null;
};

/** Stable fingerprint for the currently stuck native episode. */
export function nativeContentFingerprint(q: NativePinQuery): string {
  const id = (q.mediaContentId || '').trim().toLowerCase();
  const series = (q.seriesTitle || '').trim().toLowerCase();
  const title = (q.title || '').trim().toLowerCase();
  const season = q.season && q.season > 0 ? q.season : '';
  const episode = q.episode && q.episode > 0 ? q.episode : '';
  const gen =
    q.presenceGeneration && q.presenceGeneration > 0 ? `g${q.presenceGeneration}` : '';
  return [id, series, title, season, episode, gen].join('|');
}

/** Soft confidence for HA cast attrs (native apps are often sparse). */
export function haNativeAttrConfidence(q: NativePinQuery): 'high' | 'medium' | 'low' {
  const hasSe =
    Boolean(q.season && q.season > 0) && Boolean(q.episode && q.episode > 0);
  const hasId = Boolean((q.mediaContentId || '').trim());
  const hasTitle = Boolean((q.title || '').trim() || (q.seriesTitle || '').trim());
  if (hasSe && (hasTitle || hasId)) return 'high';
  if (hasId && hasTitle) return 'medium';
  if (hasTitle) return 'low';
  return 'low';
}

export type NativeEpisodeChangeKind =
  | 'stable'
  | 'se_advance'
  | 'fingerprint_change';

/**
 * Decide whether the native app moved to a new episode vs flaky mid-episode noise.
 * Sticky override S/E stays until a real change event.
 */
export function detectNativeEpisodeChange(input: {
  override: Pick<Override, 'seasonNumber' | 'episodeNumber' | 'contentFingerprint' | 'title'>;
  castSeason: number | null;
  castEpisode: number | null;
  fingerprint: string;
}): NativeEpisodeChangeKind {
  const ovSe =
    input.override.seasonNumber && input.override.seasonNumber > 0
      ? input.override.seasonNumber
      : null;
  const ovEp =
    input.override.episodeNumber && input.override.episodeNumber > 0
      ? input.override.episodeNumber
      : null;

  if (
    ovSe &&
    ovEp &&
    input.castSeason &&
    input.castEpisode &&
    (input.castSeason !== ovSe || input.castEpisode !== ovEp)
  ) {
    // Only treat as advance when cast is ahead (or different season).
    const castKey = input.castSeason * 1000 + input.castEpisode;
    const ovKey = ovSe * 1000 + ovEp;
    if (castKey !== ovKey) return 'se_advance';
  }

  const prevFp = (input.override.contentFingerprint || '').trim();
  if (prevFp && input.fingerprint && prevFp !== input.fingerprint) {
    // Ignore fingerprint thrash when only whitespace / empty id differs and S/E match.
    const prevParts = prevFp.split('|');
    const nextParts = input.fingerprint.split('|');
    const prevTitle = prevParts[2] || '';
    const nextTitle = nextParts[2] || '';
    const prevId = prevParts[0] || '';
    const nextId = nextParts[0] || '';
    const prevGen = prevParts[5] || '';
    const nextGen = nextParts[5] || '';
    if (prevGen && nextGen && prevGen !== nextGen) {
      return 'fingerprint_change';
    }
    if ((prevId && nextId && prevId !== nextId) || (prevTitle && nextTitle && prevTitle !== nextTitle)) {
      return 'fingerprint_change';
    }
  }

  return 'stable';
}

export type NativePlaybackSession = {
  entityId: string;
  seriesKey: string;
  appName: string;
  season: number;
  episode: number;
  contentId: string;
  fingerprint: string;
  nearEnd: boolean;
  lastSeenAt: number;
  lostAt: number | null;
  presenceGeneration?: number;
  tmdbId?: number | null;
  seriesTitle?: string;
  position?: number | null;
};

/** Next episode, wrapping to S+1E1 when the current season is exhausted. */
export function nextEpisodeSlot(
  season: number,
  episode: number,
  currentSeasonEpisodeCount?: number | null,
  hasNextSeason?: boolean
): { season: number; episode: number } {
  if (
    currentSeasonEpisodeCount &&
    currentSeasonEpisodeCount > 0 &&
    episode >= currentSeasonEpisodeCount &&
    hasNextSeason
  ) {
    return { season: season + 1, episode: 1 };
  }
  return { season, episode: episode + 1 };
}

export function isNearEndPlayback(position: number | null, duration: number | null): boolean {
  if (!(duration && duration > 30) || position == null || position < 0) return false;
  const remaining = duration - position;
  if (remaining <= NATIVE_NEAR_END_REMAINING_S) return true;
  return position / duration >= NATIVE_NEAR_END_RATIO;
}

export function seriesSessionKey(seriesTitle: string, title: string): string {
  return (seriesTitle || title || '').trim().toLowerCase();
}

/**
 * After a brief gap following near-end (or solid prior play), assume next episode
 * of the same show when S/E is still unknown.
 */
export function assumeNextEpisodeAfterGap(input: {
  session: NativePlaybackSession | null;
  now?: number;
  entityId: string;
  seriesKey: string;
  appName: string;
  castSeason: number | null;
  castEpisode: number | null;
  contentId?: string;
  tmdbId?: number | null;
  seriesTitle?: string | null;
}): { season: number; episode: number; assumed: boolean } | null {
  const session = input.session;
  if (!session) return null;
  const now = input.now ?? Date.now();
  if (session.lostAt == null) return null;
  if (now - session.lostAt > NATIVE_BINGE_GAP_MS) return null;

  const sameApp =
    !session.appName || !input.appName || session.appName === input.appName;
  const sameTmdb = Boolean(session.tmdbId && input.tmdbId && session.tmdbId === input.tmdbId);
  const sameKey = Boolean(
    session.seriesKey && input.seriesKey && session.seriesKey === input.seriesKey
  );
  const sameTitle = Boolean(
    session.seriesTitle &&
      input.seriesTitle &&
      session.seriesTitle.trim().toLowerCase() === input.seriesTitle.trim().toLowerCase()
  );
  const sameShow = sameApp && (sameTmdb || sameKey || sameTitle);
  if (!sameShow && session.entityId !== input.entityId) return null;
  if (!sameShow) return null;

  if (input.castSeason && input.castEpisode) {
    return { season: input.castSeason, episode: input.castEpisode, assumed: false };
  }

  const contentChanged =
    Boolean(input.contentId) &&
    Boolean(session.contentId) &&
    input.contentId !== session.contentId;

  if (!(session.nearEnd || contentChanged || now - session.lastSeenAt < NATIVE_BINGE_GAP_MS)) {
    return null;
  }

  const next = nextEpisodeSlot(session.season, session.episode);
  return {
    season: next.season,
    episode: next.episode,
    assumed: true,
  };
}
