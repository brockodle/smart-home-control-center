import { titleSimilarity } from './nowPlayingMeta.js';

/** Minimum title similarity (0–100) to treat NP series as the same Up Next item. */
export const UP_NEXT_NP_TITLE_SIM = 90;

export type UpNextSyncCandidate = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  tmdbId?: number | null;
  watched: boolean;
  progress?: { seasonNumber: number; episodeNumber: number } | null;
};

export type NowPlayingEpisodeHint = {
  /** Series / show title preferred; episode title alone is weaker. */
  seriesTitle?: string | null;
  title?: string | null;
  tmdbId?: number | null;
  type?: 'tv' | 'movie' | null;
  seasonNumber: number;
  episodeNumber: number;
  /** When false/undefined and no tmdbId, title match must be unique + ≥ threshold. */
  confident?: boolean;
};

export function episodeSortKey(season: number, episode: number): number {
  return season * 1000 + episode;
}

export function progressEquals(
  a: { seasonNumber: number; episodeNumber: number } | null | undefined,
  season: number,
  episode: number
): boolean {
  return Boolean(a && a.seasonNumber === season && a.episodeNumber === episode);
}

/**
 * Decide whether Now Playing should advance (or set) Up Next manual progress.
 * Never rewinds: NP episode must be ≥ existing progress.
 */
export function shouldApplyNowPlayingProgress(
  current: { seasonNumber: number; episodeNumber: number } | null | undefined,
  season: number,
  episode: number
): boolean {
  if (!(season > 0 && episode > 0)) return false;
  if (!current) return true;
  if (progressEquals(current, season, episode)) return false;
  return episodeSortKey(season, episode) >= episodeSortKey(current.seasonNumber, current.episodeNumber);
}

function matchScore(item: UpNextSyncCandidate, hint: NowPlayingEpisodeHint): number {
  if (item.type !== 'tv' || item.watched) return -Infinity;

  if (hint.tmdbId && item.tmdbId && Number(hint.tmdbId) === Number(item.tmdbId)) {
    return 10_000;
  }

  const query = (hint.seriesTitle || hint.title || '').trim();
  if (!query) return -Infinity;
  const sim = titleSimilarity(query, item.title);
  if (sim < UP_NEXT_NP_TITLE_SIM) return -Infinity;
  // Prefer confident TMDB-backed matches slightly when titles only.
  return sim + (hint.confident ? 0.5 : 0);
}

/**
 * Live title / TMDB match of Now Playing → a single active Up Next TV item.
 * Ambiguous title matches (2+ equally good) return null.
 */
export function matchUpNextItemFromNowPlaying(
  items: UpNextSyncCandidate[],
  hint: NowPlayingEpisodeHint
): UpNextSyncCandidate | null {
  if (hint.type === 'movie') return null;
  if (!(hint.seasonNumber > 0 && hint.episodeNumber > 0)) return null;

  const ranked = items
    .map((item) => ({ item, score: matchScore(item, hint) }))
    .filter((x) => Number.isFinite(x.score) && x.score > 0)
    .sort((a, b) => b.score - a.score);

  const best = ranked[0];
  if (!best) return null;

  // TMDB id matches are unique by construction when ids align.
  if (best.score >= 10_000) return best.item;

  // Title-only: require a clear single winner (no tie within 1 point).
  const second = ranked[1];
  if (second && Math.abs(best.score - second.score) < 1) return null;

  return best.item;
}
