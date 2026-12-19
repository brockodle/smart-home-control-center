import { useCallback, useState } from 'react';
import { api, ApiError } from './api';
import type { AndroidTvLaunchResult, LaunchOnTvInput } from './androidTv';

export type RokuDevice = {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
  preferred?: boolean;
  haEntityIds?: string[];
};

export type RokuDevicesResponse = {
  enabled: boolean;
  preferredTv: string | null;
  devices: RokuDevice[];
};

export type VideoTvTarget = {
  key: string;
  label: string;
  kind: 'roku' | 'android_tv';
  deviceId: string;
};

export const ROKU_SESSION_KEY = 'touchscreen.rokuDevice';

export function readRokuSessionDevice(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof sessionStorage !== 'undefined'
    ? sessionStorage
    : null
): string | null {
  try {
    return storage?.getItem(ROKU_SESSION_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function writeRokuSessionDevice(
  deviceId: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null | undefined = typeof sessionStorage !==
  'undefined'
    ? sessionStorage
    : null
): void {
  try {
    if (!deviceId) {
      storage?.removeItem(ROKU_SESSION_KEY);
      return;
    }
    storage?.setItem(ROKU_SESSION_KEY, deviceId);
  } catch {
    /* private mode */
  }
}

export function resolveRokuDevice(
  devices: RokuDevice[] | undefined,
  preferredTv?: string | null,
  sessionId?: string | null
): RokuDevice | null {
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
  return enabled.find((d) => d.preferred) || enabled[0] || null;
}

export function messageForRokuLaunchResult(r: AndroidTvLaunchResult & { forceTranscodeHint?: string | null }): string {
  const hint = r.forceTranscodeHint?.trim();
  if (r.message) {
    return hint && !r.message.includes(hint) ? `${r.message} ${hint}` : r.message;
  }
  switch (r.code) {
    case 'TITLE_OPENED':
      return `Opened the title in ${r.provider || 'the app'}.${hint ? ` ${hint}` : ''}`;
    case 'APP_LAUNCHED_WITHOUT_DEEP_LINK':
      return `Opened ${r.provider || 'the app'}, but the title link was unavailable.${hint ? ` ${hint}` : ''}`;
    case 'CHANNEL_NOT_INSTALLED':
      return 'That channel is not installed on the Roku.';
    case 'ROKU_LIMITED_MODE':
      return 'Enable Control by mobile apps on the Roku (full, not Limited).';
    case 'ROKU_UNREACHABLE':
    case 'ROKU_TIMEOUT':
      return 'Roku is offline or unreachable on the LAN.';
    case 'UNSUPPORTED_PROVIDER':
      return 'This provider cannot be launched on the Roku yet.';
    default:
      return r.success ? 'Launch succeeded.' : 'Launch failed.';
  }
}

export function useRokuLaunch() {
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null);
  const [status, setStatus] = useState<string>('');
  const [result, setResult] = useState<AndroidTvLaunchResult | null>(null);
  const [error, setError] = useState<string>('');

  const launch = useCallback(async (input: LaunchOnTvInput) => {
    if (activeMediaId) return null;
    setActiveMediaId(input.mediaId);
    setError('');
    setResult(null);
    setStatus(`Connecting to ${input.deviceName || 'Roku'}…`);
    try {
      setStatus(`Opening ${input.title || 'title'}…`);
      const r = await api<AndroidTvLaunchResult>(
        `/api/roku/devices/${encodeURIComponent(input.deviceId)}/launch`,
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
    await api(`/api/roku/devices/${encodeURIComponent(deviceId)}/remote`, {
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
