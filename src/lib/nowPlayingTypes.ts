import type { ServicesConfig } from './types';

/** Home Assistant media_player supported_features bits. */
export const MediaFeature = {
  PAUSE: 1,
  SEEK: 2,
  VOLUME_SET: 4,
  VOLUME_MUTE: 8,
  PREVIOUS_TRACK: 16,
  NEXT_TRACK: 32,
  TURN_ON: 128,
  TURN_OFF: 256,
  STOP: 4096,
  PLAY: 16384,
} as const;

export type HaMediaAttrs = {
  friendly_name?: string;
  supported_features?: number;
  volume_level?: number;
  is_volume_muted?: boolean;
  media_title?: string;
  media_artist?: string;
  media_album_name?: string;
  media_album_artist?: string;
  media_series_title?: string;
  media_season?: number | string;
  media_episode?: number | string;
  media_episode_title?: string;
  media_channel?: string;
  media_duration?: number;
  media_position?: number;
  media_position_updated_at?: string;
  media_content_type?: string;
  media_content_id?: string;
  media_image_url?: string;
  app_name?: string;
  app_id?: string;
  source?: string;
  source_list?: string[];
  entity_picture?: string;
  /** HA media_player device_class: tv | speaker | … */
  device_class?: string;
  /** Home Cinema catalog enrichment (from home_cinema_server). */
  hc_overview?: string;
  hc_episode_overview?: string;
  hc_year?: number;
  hc_tmdb_id?: number;
  hc_tvdb_id?: string;
  hc_imdb_id?: string;
  hc_backdrop_url?: string;
  hc_logo_url?: string;
  hc_episode_still_url?: string;
  hc_poster_url?: string;
  hc_genres?: string[];
  hc_rating?: number;
  hc_tagline?: string;
  hc_path?: string;
  hc_root?: number;
};

export type HaMediaEntity = {
  entity_id: string;
  state: string;
  name: string;
  domain: string;
  unavailable?: boolean;
  attributes?: HaMediaAttrs;
};
export type AudiobookShelfCandidate = {
  absItemId: string;
  title: string;
  author: string | null;
  posterUrl: string | null;
  score: number;
  matchedFrom: 'asin' | 'pick' | 'context';
};

export type NowPlayingMeta = {
  matched: boolean;
  confident?: boolean;
  matchScore?: number;
  source?: 'tmdb' | 'override' | 'jellyfin' | 'home_cinema' | 'youtube' | 'audiobook' | 'musicbrainz';
  type?: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | 'game';
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  title?: string;
  /** Channel (YouTube), author (audiobook), or artist (music). */
  artist?: string | null;
  overview?: string | null;
  year?: string | null;
  genres?: string[];
  rating?: number | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  logoUrl?: string | null;
  /** Movie/game marketing line, or game companies joined. */
  tagline?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  episodeName?: string | null;
  episodeOverview?: string | null;
  episodeStillUrl?: string | null;
  jellyfinId?: string;
  /** Episode/movie runtime seconds from TMDB when ECP omits duration. */
  runtimeSec?: number | null;
  correction?: {
    hasOverride: boolean;
    dismissedCount: number;
  };
  shelfCandidate?: AudiobookShelfCandidate;
  /** Soft Correct chips when auto-match fails for a known streaming app. */
  suggestions?: Array<{
    tmdbId?: number;
    type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | string;
    title: string;
    year?: string | null;
    posterUrl?: string | null;
    overview?: string | null;
    matchedAs?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    source?: string;
  }>;
  error?: string;
};
export type JellyfinNowPlayingItem = {
  Id?: string;
  Name?: string;
  SeriesName?: string;
  Type?: string;
  Overview?: string;
  ProductionYear?: number;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  SeriesId?: string;
  PrimaryImageItemId?: string;
  RunTimeTicks?: number;
  /** Present on movies; episode items usually carry episode-level ids (skip for logos). */
  ProviderIds?: Record<string, string>;
};

export type JellyfinSession = {
  Id: string;
  DeviceName?: string;
  Client?: string;
  /** False when the client WebSocket is down — Session Playstate is ignored. */
  SupportsRemoteControl?: boolean;
  SupportsMediaControl?: boolean;
  NowPlayingItem?: JellyfinNowPlayingItem;
  PlayState?: {
    IsPaused?: boolean;
    PositionTicks?: number;
    VolumeLevel?: number;
    CanSeek?: boolean;
  };
};
/** Lower = higher priority. Home Cinema → Rivendell → Power Crystal → other TV/JF → Rock U → display → speaker. */
export type NowPlayingDeviceTier = -1 | 0 | 1 | 2 | 3 | 4 | 5;
export type NowPlayingCapabilities = {
  playPause: boolean;
  stop: boolean;
  previous: boolean;
  next: boolean;
  seek: boolean;
  volume: boolean;
  mute: boolean;
  turnOn: boolean;
  turnOff: boolean;
};
export type NowPlayingSearchHit = {
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | 'game';
  title: string;
  year: string | null;
  posterUrl: string | null;
  overview: string | null;
  source?: 'tmdb' | 'tvdb' | 'both' | 'youtube' | 'audiobook' | 'audible' | 'audiobookshelf' | 'musicbrainz';
  /** Channel (YouTube), author (audiobook), or artist (music). */
  subtitle?: string | null;
  /** When search matched via an episode title under this show. */
  matchedAs?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
};

export type UpNextLaunchExpectation = {
  at: string;
  expiresAt: string;
  deviceId: string;
  deviceName?: string;
  provider: string;
  mediaId: string;
  mediaType: 'movie' | 'tv' | 'episode';
  title: string;
  tmdbId?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
};

export type BingeAssumption = {
  at: string;
  expiresAt: string;
  entityId: string;
  seriesKey: string;
  seriesTitle: string;
  appName?: string | null;
  seasonNumber: number;
  episodeNumber: number;
  upNextItemId?: string | null;
  presenceGeneration?: number | null;
  tmdbId?: number | null;
  kind?: 'gap' | 'near_end';
};

export type JellyfinCastPlaylist = {
  entityId: string;
  index: number;
  trackCount: number;
  albumTitle: string | null;
  tracks: Array<{
    itemId: string;
    title: string;
    artist: string;
    durationSec: number | null;
  }>;
};

export type OverrideEnrichmentResult = {
  meta?: NowPlayingMeta;
  needsConfirm?: boolean;
  shelfCandidate?: AudiobookShelfCandidate;
};

export type NowPlayingApi = {
  loading: boolean;
  error: string;
  /** False when cellular / public network — NP transport is parked. */
  networkAllowed: boolean;
  cfg: ServicesConfig | null;
  nowPlaying: HaMediaEntity | null;
  /** Manual Smart Home pin; null = follow auto priority. */
  nowPlayingOverrideId: string | null;
  setNowPlayingOverride: (entityId: string | null) => void;
  active: boolean;
  caps: NowPlayingCapabilities;
  position: number;
  duration: number;
  meta: NowPlayingMeta | null;
  metaLoading: boolean;
  /** Hub-cast album queue when the active player is that cast target. */
  castPlaylist: JellyfinCastPlaylist | null;
  skipCastTrack: (index: number) => Promise<void>;
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
  refresh: (initial?: boolean) => Promise<void>;
  refreshMeta: () => Promise<void>;
  dismissEnrichment: () => Promise<void>;
  overrideEnrichment: (
    hit: {
      tmdbId?: number;
      youtubeVideoId?: string;
      openLibraryKey?: string;
      audibleAsin?: string;
      absItemId?: string;
      musicBrainzId?: string;
      type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | 'game';
      title?: string;
      posterUrl?: string | null;
      subtitle?: string | null;
      season?: number | null;
      episode?: number | null;
    },
    opts?: { confirmShelf?: boolean; skipShelfMatch?: boolean }
  ) => Promise<OverrideEnrichmentResult>;
  setEpisodeEnrichment: (input: {
    tmdbId: number;
    title?: string;
    season: number;
    episode: number;
  }) => Promise<void>;
  resetEnrichment: () => Promise<void>;
  searchEnrichment: (
    query: string,
    opts?: { mode?: 'default' | 'episode' }
  ) => Promise<{ results: NowPlayingSearchHit[]; error?: string }>;
  /** Recent Up Next TV launch to confirm against unknown Now Playing. */
  launchExpectation: UpNextLaunchExpectation | null;
  confirmLaunchExpectation: () => Promise<void>;
  dismissLaunchExpectation: () => Promise<void>;
  bingeAssumption: BingeAssumption | null;
  confirmBingeAssumption: () => Promise<void>;
  dismissBingeAssumption: () => Promise<void>;
  call: (service: string, extra?: Record<string, unknown>) => Promise<void>;
  /** Live Jellyfin Sessions (for Sync Play / multi-device align). */
  jellyfinSessions: JellyfinSession[];
};
