import { useCallback, useState } from 'react';
import { api, ApiError } from './api';

export type AndroidTvLaunchResult = {
  success: boolean;
  code: string;
  message: string;
  deviceId: string;
  deviceName: string;
  provider?: string;
  deepLinkAttempted: boolean;
  appOpened: boolean;
  titleOpened: boolean;
  playbackConfirmed: boolean;
  forceTranscodeHint?: string | null;
};

export type LaunchOnTvInput = {
  deviceId: string;
  /** Display name for launch status (e.g. Rock U). */
  deviceName?: string;
  mediaId: string;
  mediaType: 'movie' | 'tv' | 'episode';
  provider: string;
  title?: string;
  tmdbId?: number | null;
  jellyfinId?: string | null;
  seasonNumber?: number;
  episodeNumber?: number;
};

export type AndroidTvDevice = {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
  preferred?: boolean;
};

export type AndroidTvDevicesResponse = {
  enabled: boolean;
  preferredTv: string | null;
  preferredProviderIds: string[];
  devices: AndroidTvDevice[];
};

export const ANDROID_TV_SESSION_KEY = 'touchscreen.androidTvDevice';

export function readAndroidTvSessionDevice(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof sessionStorage !== 'undefined'
    ? sessionStorage
    : null
): string | null {
  try {
    return storage?.getItem(ANDROID_TV_SESSION_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function writeAndroidTvSessionDevice(
  deviceId: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = typeof sessionStorage !==
  'undefined'
    ? sessionStorage
    : null
): void {
  try {
    if (!deviceId) {
      storage?.removeItem(ANDROID_TV_SESSION_KEY);
      return;
    }
    storage?.setItem(ANDROID_TV_SESSION_KEY, deviceId);
  } catch {
    /* private mode */
  }
}

/** Session pick → preferredTv → first enabled device. */
export function resolveAndroidTvDevice(
  devices: AndroidTvDevice[] | undefined,
  preferredTv?: string | null,
  sessionId?: string | null
): AndroidTvDevice | null {
  const enabled = (devices || []).filter((d) => d.enabled !== false);
  if (!enabled.length) return null;
  if (sessionId) {
    const hit = enabled.find((d) => d.id === sessionId);
    if (hit) return hit;
  }
  if (preferredTv) {
    const hit = enabled.find((d) => d.id === preferredTv);
    if (hit) return hit;
  }
  return enabled[0] || null;
}

export function messageForLaunchResult(r: AndroidTvLaunchResult): string {
  if (r.message) return r.message;
  switch (r.code) {
    case 'TITLE_OPENED':
      return `Opened the title in ${r.provider || 'the app'}.`;
    case 'APP_LAUNCHED_WITHOUT_DEEP_LINK':
      return `Opened ${r.provider || 'the app'}, but the title link was unavailable.`;
    case 'PACKAGE_NOT_INSTALLED':
      return 'That app is not installed on the TV.';
    case 'ADB_DEVICE_OFFLINE':
    case 'ADB_DEVICE_DISCONNECTED':
      return 'TV is offline.';
    case 'ADB_DEVICE_UNAUTHORIZED':
      return 'Wireless debugging authorization is required.';
    case 'UNSUPPORTED_PROVIDER':
      return 'This provider cannot be launched on the TV yet.';
    default:
      return r.success ? 'Launch succeeded.' : 'Launch failed.';
  }
}

export function useAndroidTvLaunch() {
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('');
  const [result, setResult] = useState<AndroidTvLaunchResult | null>(null);
  const [error, setError] = useState<string>('');

  const launch = useCallback(async (input: LaunchOnTvInput) => {
    if (activeMediaId) return null;
    setActiveMediaId(input.mediaId);
    setError('');
    setResult(null);
    setStatus(`Connecting to ${input.deviceName || 'TV'}…`);
    try {
      setStatus(`Opening ${input.title || 'title'}…`);
      const r = await api<AndroidTvLaunchResult>(
        `/api/android-tv/devices/${encodeURIComponent(input.deviceId)}/launch`,
        {
          method: 'POST',
          body: JSON.stringify({
            mediaId: input.mediaId,
            mediaType: input.mediaType,
            provider: input.provider,
            title: input.title,
            tmdbId: input.tmdbId,
            jellyfinId: input.jellyfinId,
            seasonNumber: input.seasonNumber,
            episodeNumber: input.episodeNumber,
          }),
        }
      );
      setResult(r);
      setStatus('');
      return r;
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Launch failed';
      setError(msg);
      setStatus('');
      return null;
    } finally {
      setActiveMediaId(null);
    }
  }, [activeMediaId]);

  const sendRemote = useCallback(async (deviceId: string, action: string) => {
    await api(`/api/android-tv/devices/${encodeURIComponent(deviceId)}/remote`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
  }, []);

  return {
    launch,
    sendRemote,
    activeMediaId,
    status,
    result,
    error,
    busy: Boolean(activeMediaId),
    clearResult: () => setResult(null),
  };
}
