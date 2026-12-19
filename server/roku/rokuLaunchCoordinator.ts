import { config } from '../config.js';
import { setLaunchExpectation } from '../lib/upNextLaunchExpectation.js';
import { createRokuEcpClient, type RokuEcpClient } from './rokuEcpClient.js';
import {
  getPreferredRokuDevice,
  getRokuDeviceById,
  readServicesRoku,
} from './rokuDeviceRegistry.js';
import { isRokuError, RokuError } from './rokuErrors.js';
import { resolveRokuLaunch } from './rokuLaunchResolver.js';
import { verifyJellyfinForceTranscodeAfterLaunch } from './rokuJellyfinTranscodeVerify.js';
import {
  channelInstalled,
  getRokuProvider,
  listRokuProviders,
} from './rokuProviderRegistry.js';
import type {
  LaunchMediaInput,
  RemoteAction,
  RokuDeviceConfig,
  RokuLaunchResult,
  RokuResultCode,
} from './rokuTypes.js';
import { ROKU_REMOTE_KEYS } from './rokuTypes.js';

function baseResult(
  device: RokuDeviceConfig,
  partial: Partial<RokuLaunchResult> & Pick<RokuLaunchResult, 'success' | 'code' | 'message'>
): RokuLaunchResult {
  return {
    deviceId: device.id,
    deviceName: device.name,
    deepLinkAttempted: false,
    appOpened: false,
    titleOpened: false,
    playbackConfirmed: false,
    ...partial,
  };
}

export type RokuLaunchCoordinator = {
  listDevices(): {
    enabled: boolean;
    preferredTv: string | null;
    devices: Array<RokuDeviceConfig & { preferred: boolean }>;
  };
  deviceStatus(deviceId: string): Promise<{
    device: RokuDeviceConfig;
    online: boolean;
    limitedMode: boolean;
    info: Awaited<ReturnType<RokuEcpClient['deviceInfo']>> | null;
    activeApp: Awaited<ReturnType<RokuEcpClient['activeApp']>> | null;
    mediaPlayer: Awaited<ReturnType<RokuEcpClient['mediaPlayer']>> | null;
    error?: string;
  }>;
  providers(deviceId: string, refresh?: boolean): Promise<{
    deviceId: string;
    apps: Awaited<ReturnType<RokuEcpClient['listApps']>> | null;
    providers: Array<{
      key: string;
      displayName: string;
      channelId: string;
      installed: boolean | null;
      canDeepLink: boolean;
    }>;
    limitedMode: boolean;
  }>;
  launch(deviceId: string, media: LaunchMediaInput): Promise<RokuLaunchResult>;
  remote(deviceId: string, action: RemoteAction): Promise<{ ok: boolean; code: RokuResultCode; action: RemoteAction }>;
};

export function createRokuLaunchCoordinator(deps?: {
  ecp?: RokuEcpClient;
}): RokuLaunchCoordinator {
  const ecp = deps?.ecp || createRokuEcpClient();
  const appsCache = new Map<string, { at: number; apps: Awaited<ReturnType<RokuEcpClient['listApps']>> | null; limited: boolean }>();

  async function loadApps(device: RokuDeviceConfig, refresh: boolean) {
    const cached = appsCache.get(device.id);
    if (!refresh && cached && Date.now() - cached.at < 60_000) {
      return cached;
    }
    try {
      const apps = await ecp.listApps(device);
      const entry = { at: Date.now(), apps, limited: false };
      appsCache.set(device.id, entry);
      return entry;
    } catch (err) {
      if (isRokuError(err) && err.code === 'ROKU_LIMITED_MODE') {
        const entry = { at: Date.now(), apps: null, limited: true };
        appsCache.set(device.id, entry);
        return entry;
      }
      throw err;
    }
  }

  return {
    listDevices() {
      const { preferredTv, featureEnabled, devices } = readServicesRoku();
      const pref = preferredTv || devices[0]?.id || null;
      return {
        enabled: config.roku.enabled && featureEnabled,
        preferredTv: pref,
        devices: devices.map((d) => ({
          ...d,
          preferred: d.id === pref,
        })),
      };
    },

    async deviceStatus(deviceId) {
      const device = getRokuDeviceById(deviceId);
      try {
        const info = await ecp.deviceInfo(device);
        let activeApp = null;
        let mediaPlayer = null;
        let limitedMode = false;
        try {
          activeApp = await ecp.activeApp(device);
        } catch (err) {
          if (isRokuError(err) && err.code === 'ROKU_LIMITED_MODE') limitedMode = true;
        }
        try {
          mediaPlayer = await ecp.mediaPlayer(device);
        } catch (err) {
          if (isRokuError(err) && err.code === 'ROKU_LIMITED_MODE') limitedMode = true;
        }
        return { device, online: true, limitedMode, info, activeApp, mediaPlayer };
      } catch (err) {
        return {
          device,
          online: false,
          limitedMode: isRokuError(err) && err.code === 'ROKU_LIMITED_MODE',
          info: null,
          activeApp: null,
          mediaPlayer: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async providers(deviceId, refresh = false) {
      const device = getRokuDeviceById(deviceId);
      const loaded = await loadApps(device, refresh);
      return {
        deviceId: device.id,
        apps: loaded.apps,
        limitedMode: loaded.limited,
        providers: listRokuProviders().map((def) => {
          const channelId =
            loaded.apps?.find((a) =>
              def.nameAliases.some((n) => a.name.toLowerCase().includes(n))
            )?.id || def.defaultChannelId;
          return {
            key: def.key,
            displayName: def.displayName,
            channelId,
            installed: loaded.apps ? channelInstalled(loaded.apps, channelId) : null,
            canDeepLink: def.canDeepLink,
          };
        }),
      };
    },

    async launch(deviceId, media) {
      if (!config.roku.enabled) {
        throw new RokuError('ROKU_DISABLED', 'Roku control is disabled', 503);
      }
      const device = getRokuDeviceById(deviceId);
      const appsLoaded = await loadApps(device, false).catch(() => ({
        apps: null as null,
        limited: true,
      }));
      const resolved = await resolveRokuLaunch({
        media,
        installedApps: appsLoaded.apps,
      });
      const def = getRokuProvider(resolved.provider);

      if (appsLoaded.apps && !channelInstalled(appsLoaded.apps, resolved.channelId)) {
        return baseResult(device, {
          success: false,
          code: 'CHANNEL_NOT_INSTALLED',
          message: `${def.displayName} is not installed on ${device.name}.`,
          provider: def.key,
        });
      }

      const titleLabel = media.title?.trim() || 'title';

      try {
        if (resolved.canOpenTitle && Object.keys(resolved.params).length) {
          await ecp.launch(device, resolved.channelId, resolved.params);
          let forceTranscodeHint: string | null = null;
          if (def.key === 'jellyfin') {
            forceTranscodeHint = await verifyJellyfinForceTranscodeAfterLaunch().catch(() => null);
          }
          const result = baseResult(device, {
            success: true,
            code: 'TITLE_OPENED',
            message: forceTranscodeHint
              ? `Opened ${titleLabel} in ${def.displayName} on ${device.name}. ${forceTranscodeHint}`
              : `Opened ${titleLabel} in ${def.displayName} on ${device.name}.`,
            provider: def.key,
            deepLinkAttempted: true,
            appOpened: true,
            titleOpened: true,
            forceTranscodeHint,
          });
          try {
            setLaunchExpectation({
              deviceId: device.id,
              deviceName: device.name,
              provider: def.key,
              mediaId: media.mediaId,
              mediaType: media.mediaType,
              title: media.title || titleLabel,
              tmdbId: media.tmdbId,
              seasonNumber: media.seasonNumber ?? null,
              episodeNumber: media.episodeNumber ?? null,
            });
          } catch {
            /* ignore */
          }
          const { theaterModeForDeviceLaunch } = await import('../lib/theaterMode.js');
          void theaterModeForDeviceLaunch(device.id);
          return result;
        }

        await ecp.launch(device, resolved.channelId);
        let forceTranscodeHint: string | null = null;
        if (def.key === 'jellyfin') {
          forceTranscodeHint = await verifyJellyfinForceTranscodeAfterLaunch().catch(() => null);
        }
        const result = baseResult(device, {
          success: true,
          code: 'APP_LAUNCHED_WITHOUT_DEEP_LINK',
          message: forceTranscodeHint
            ? `Opened ${def.displayName} on ${device.name}; no title deep link available. ${forceTranscodeHint}`
            : `Opened ${def.displayName} on ${device.name}; no title deep link available.`,
          provider: def.key,
          deepLinkAttempted: false,
          appOpened: true,
          titleOpened: false,
          forceTranscodeHint,
        });
        try {
          setLaunchExpectation({
            deviceId: device.id,
            deviceName: device.name,
            provider: def.key,
            mediaId: media.mediaId,
            mediaType: media.mediaType,
            title: media.title || titleLabel,
            tmdbId: media.tmdbId,
            seasonNumber: media.seasonNumber ?? null,
            episodeNumber: media.episodeNumber ?? null,
          });
        } catch {
          /* ignore */
        }
        const { theaterModeForDeviceLaunch } = await import('../lib/theaterMode.js');
        void theaterModeForDeviceLaunch(device.id);
        return result;
      } catch (err) {
        if (isRokuError(err)) {
          return baseResult(device, {
            success: false,
            code: err.code,
            message: err.message,
            provider: def.key,
            deepLinkAttempted: resolved.canOpenTitle,
          });
        }
        throw err;
      }
    },

    async remote(deviceId, action) {
      const device = getRokuDeviceById(deviceId);
      const key = ROKU_REMOTE_KEYS[action];
      if (!key) throw new RokuError('INVALID_REQUEST', `Unknown remote action “${action}”`, 400);
      await ecp.keypress(device, key);
      return { ok: true, code: 'REMOTE_SENT' as const, action };
    },
  };
}

let singleton: RokuLaunchCoordinator | null = null;

export function getRokuLaunchCoordinator(): RokuLaunchCoordinator {
  if (!singleton) singleton = createRokuLaunchCoordinator();
  return singleton;
}

export function getPreferredRokuOrNull(): RokuDeviceConfig | null {
  return getPreferredRokuDevice();
}
