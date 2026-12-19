export type AndroidTvDeviceConfig = {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
};

export type AndroidTvProviderKey =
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

export type AndroidTvProviderDef = {
  key: AndroidTvProviderKey;
  displayName: string;
  packageName: string;
  allowedHosts: string[];
  /** TMDB / HA display-name aliases (lowercased). */
  nameAliases: string[];
};

export type AdbDeviceState =
  | 'device'
  | 'offline'
  | 'unauthorized'
  | 'disconnected'
  | 'unknown';

export type AndroidTvResultCode =
  | 'ADB_DISABLED'
  | 'ADB_NOT_INSTALLED'
  | 'ADB_DEVICE_NOT_CONFIGURED'
  | 'ADB_DEVICE_DISCONNECTED'
  | 'ADB_DEVICE_OFFLINE'
  | 'ADB_DEVICE_UNAUTHORIZED'
  | 'ADB_CONNECTION_FAILED'
  | 'ADB_TIMEOUT'
  | 'PACKAGE_NOT_INSTALLED'
  | 'UNSUPPORTED_PROVIDER'
  | 'INVALID_MEDIA_URL'
  | 'TITLE_LINK_UNAVAILABLE'
  | 'INTENT_NOT_RESOLVED'
  | 'INTENT_LAUNCH_FAILED'
  | 'APP_LAUNCH_FAILED'
  | 'APP_LAUNCHED_WITHOUT_DEEP_LINK'
  | 'TITLE_OPENED'
  | 'LAUNCH_SUCCEEDED'
  | 'INVALID_REQUEST'
  | 'REMOTE_SENT';

export type AndroidTvLaunchResult = {
  success: boolean;
  code: AndroidTvResultCode;
  message: string;
  deviceId: string;
  deviceName: string;
  provider?: string;
  deepLinkAttempted: boolean;
  appOpened: boolean;
  titleOpened: boolean;
  playbackConfirmed: boolean;
};

export type ResolvedProviderLaunch = {
  provider: AndroidTvProviderKey;
  packageName: string;
  displayName: string;
  launchUrl?: string;
  canOpenTitle: boolean;
  canOpenApp: boolean;
};

export type MediaProviderLink = {
  provider: string;
  discoveryUrl?: string;
  launchUrl?: string;
  externalContentId?: string;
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
  providerLink?: MediaProviderLink;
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

export const REMOTE_KEYCODES: Record<RemoteAction, string> = {
  up: 'KEYCODE_DPAD_UP',
  down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT',
  right: 'KEYCODE_DPAD_RIGHT',
  select: 'KEYCODE_DPAD_CENTER',
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  playPause: 'KEYCODE_MEDIA_PLAY_PAUSE',
  play: 'KEYCODE_MEDIA_PLAY',
  pause: 'KEYCODE_MEDIA_PAUSE',
  stop: 'KEYCODE_MEDIA_STOP',
};
