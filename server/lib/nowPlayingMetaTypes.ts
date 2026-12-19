export type NowPlayingMetaQuery = {
  title?: string | null;
  seriesTitle?: string | null;
  season?: number | null;
  episode?: number | null;
  contentType?: string | null;
  appName?: string | null;
  mediaContentId?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  positionSec?: number | null;
  deviceName?: string | null;
  username?: string | null;
  entityId?: string | null;
  presenceGeneration?: number | null;
};

/** Soft Correct chips when auto-match fails for a known streaming app. */
export type NowPlayingMetaSuggestion = {
  tmdbId?: number;
  type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music';
  title: string;
  year?: string | null;
  posterUrl?: string | null;
  overview?: string | null;
  matchedAs?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  source?: string;
};

export type NowPlayingMeta = {
  matched: boolean;
  confident?: boolean;
  matchScore?: number;
  source?: 'tmdb' | 'override' | 'youtube' | 'audiobook' | 'musicbrainz';
  type?: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music';
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  title?: string;
  artist?: string | null;
  overview?: string | null;
  year?: string | null;
  genres?: string[];
  rating?: number | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  logoUrl?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  episodeName?: string | null;
  episodeOverview?: string | null;
  episodeStillUrl?: string | null;
  runtimeSec?: number | null;
  correction?: {
    hasOverride: boolean;
    dismissedCount: number;
  };
  shelfCandidate?: {
    absItemId: string;
    title: string;
    author: string | null;
    posterUrl: string | null;
    score: number;
    matchedFrom: 'asin' | 'pick' | 'context';
  };
  /** Top search hits when unmatched but casting app is known (Max / Netflix / …). */
  suggestions?: NowPlayingMetaSuggestion[];
  error?: string;
};
