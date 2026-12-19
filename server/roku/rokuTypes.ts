export type RokuDeviceConfig = {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
  /** HA media_player entity ids for Now Playing / launch expectations. */
  haEntityIds: string[];
};

export type RokuProviderKey =
  | 'netflix'
  | 'youtube'
  | 'prime_video'
  | 'disney_plus'
  | 'hulu'
  | 'max'
  | 'paramount_plus'
  | 'peacock'
  | 'apple_tv'
  | 'jellyfin';

export type RokuProviderDef = {
  key: RokuProviderKey;
  displayName: string;
  /** Default channel id when /query/apps is unavailable. */
  defaultChannelId: string;
  /** Match installed app names from /query/apps. */
  nameAliases: string[];
  canDeepLink: boolean;
};

export type RokuApp = {
  id: string;
  name: string;
  type?: string;
  version?: string;
};

export type RokuActiveApp = {
  id: string;
  name: string;
  type?: string;
};

export type RokuMediaPlayerStatus = {
  state: string | null;
  error: string | null;
  title: string | null;
  /** Channel content id when ECP exposes one (YouTube video id, etc.). */
  contentId: string | null;
  positionMs: number | null;
  durationMs: number | null;
  /** Live streams have no useful VOD duration. */
  isLive: boolean;
  raw: string;
};

export type RokuDeviceInfo = {
  modelName: string | null;
  modelNumber: string | null;
  serialNumber: string | null;
  userDeviceName: string | null;
  softwareVersion: string | null;
  raw: string;
};

export type RokuResultCode =
  | 'ROKU_DISABLED'
  | 'ROKU_DEVICE_NOT_CONFIGURED'
  | 'ROKU_UNREACHABLE'
  | 'ROKU_TIMEOUT'
  | 'ROKU_LIMITED_MODE'
  | 'ROKU_HTTP_ERROR'
  | 'CHANNEL_NOT_INSTALLED'
  | 'UNSUPPORTED_PROVIDER'
  | 'APP_LAUNCH_FAILED'
  | 'APP_LAUNCHED_WITHOUT_DEEP_LINK'
  | 'TITLE_OPENED'
  | 'INVALID_REQUEST'
  | 'REMOTE_SENT';

export type RokuLaunchResult = {
  success: boolean;
  code: RokuResultCode;
  message: string;
  deviceId: string;
  deviceName: string;
  provider?: string;
  deepLinkAttempted: boolean;
  appOpened: boolean;
  titleOpened: boolean;
  playbackConfirmed: boolean;
  /** Present when post-launch session still Direct Plays DTS/TrueHD. */
  forceTranscodeHint?: string | null;
};

export type LaunchMediaInput = {
  mediaId: string;
  mediaType: 'movie' | 'tv' | 'episode';
  provider: string;
  title?: string;
  tmdbId?: number | null;
  jellyfinId?: string | null;
  seasonNumber?: number;
  episodeNumber?: number;
  providerLink?: {
    provider: string;
    discoveryUrl?: string;
    launchUrl?: string;
    externalContentId?: string;
  };
};

export type RemoteAction =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'select'
  | 'back'
  | 'home'
  | 'playPause'
  | 'play'
  | 'pause'
  | 'stop';

/** Roku ECP keypress names. */
export const ROKU_REMOTE_KEYS: Record<RemoteAction, string> = {
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  select: 'Select',
  back: 'Back',
  home: 'Home',
  playPause: 'Play',
  play: 'Play',
  pause: 'Play',
  stop: 'Play',
};
