import { config } from '../config.js';
import { AndroidTvError, isAndroidTvError } from './androidTvErrors.js';
import {
  deviceSerial,
  findHostDeviceSerial,
  getDeviceById,
  getPreferredDevice,
  readServicesAndroidTv,
} from './androidTvDeviceRegistry.js';
import { createAndroidTvAdbService, redactUrl, type AndroidTvAdbService } from './androidTvAdbService.js';
import { createProcessRunner, type ProcessRunner } from './processRunner.js';
import { getProvider, listProviders, packageInstalled } from './androidTvProviderRegistry.js';
import { resolveProviderLaunch as defaultResolveProviderLaunch } from './providerLaunchResolver.js';
import { resolveJellyfinLaunch } from './jellyfinLaunchResolver.js';
import type {
  AndroidTvDeviceConfig,
  AndroidTvLaunchResult,
  LaunchMediaInput,
  RemoteAction,
  ResolvedProviderLaunch,
} from './androidTvTypes.js';

export type LastLaunchSnapshot = AndroidTvLaunchResult & { at: string };

let lastLaunch: LastLaunchSnapshot | null = null;
const packageCache = new Map<string, { at: number; stdout: string }>();
const PACKAGE_CACHE_MS = 60_000;

/** Test helper — clear in-memory ADB package cache / last launch. */
export function clearAndroidTvCaches() {
  packageCache.clear();
  lastLaunch = null;
}

function logOp(fields: Record<string, unknown>) {
  console.log(JSON.stringify({ scope: 'android-tv', ...fields }));
}

function baseResult(
  device: AndroidTvDeviceConfig,
  partial: Partial<AndroidTvLaunchResult> & Pick<AndroidTvLaunchResult, 'success' | 'code' | 'message'>
): AndroidTvLaunchResult {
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

export function getLastLaunch(): LastLaunchSnapshot | null {
  return lastLaunch;
}

export function createLaunchCoordinator(deps?: {
  runner?: ProcessRunner;
  adb?: AndroidTvAdbService;
  resolveProviderLaunch?: (input: {
    media: LaunchMediaInput;
  }) => Promise<ResolvedProviderLaunch>;
}) {
  const runner = deps?.runner || createProcessRunner();
  const adb = deps?.adb || createAndroidTvAdbService(runner);
  const resolveStreaming = deps?.resolveProviderLaunch || defaultResolveProviderLaunch;

  async function getPackages(device: AndroidTvDeviceConfig, refresh = false): Promise<string> {
    const serial = deviceSerial(device);
    const cached = packageCache.get(serial);
    if (!refresh && cached && Date.now() - cached.at < PACKAGE_CACHE_MS) {
      return cached.stdout;
    }
    const stdout = await adb.listPackages(device);
    packageCache.set(serial, { at: Date.now(), stdout });
    return stdout;
  }

  async function ensureReady(device: AndroidTvDeviceConfig) {
    if (!config.androidTv.enabled) {
      throw new AndroidTvError('ADB_DISABLED', 'Android TV ADB control is disabled', 503);
    }
    const { featureEnabled } = readServicesAndroidTv();
    if (!featureEnabled) {
      throw new AndroidTvError('ADB_DISABLED', 'Android TV is disabled in services.json', 503);
    }
    const available = await adb.adbAvailable();
    if (!available) {
      throw new AndroidTvError('ADB_NOT_INSTALLED', 'adb is not installed on this host', 503);
    }
    await adb.ensureConnected(device);
  }

  return {
    listDevices() {
      const { devices, preferredTv, featureEnabled, preferredProviderIds } = readServicesAndroidTv();
      return {
        enabled: config.androidTv.enabled && featureEnabled,
        preferredTv,
        preferredProviderIds,
        devices: devices.map((d) => ({
          id: d.id,
          name: d.name,
          host: d.host,
          port: d.port,
          enabled: d.enabled,
          preferred: d.id === preferredTv,
        })),
      };
    },

    async deviceStatus(deviceId: string) {
      const device = getDeviceById(deviceId);
      let adbInstalled = false;
      let state = 'unknown' as string;
      try {
        adbInstalled = await adb.adbAvailable();
        if (adbInstalled) {
          const states = await adb.listDeviceStates();
          const exact = states.get(deviceSerial(device));
          if (exact) {
            state = exact;
          } else {
            const hostHit = findHostDeviceSerial(states, device.host);
            state = hostHit?.state || 'disconnected';
            if (hostHit?.state === 'device' && hostHit.port !== device.port) {
              device.port = hostHit.port;
            }
          }
        }
      } catch (err) {
        if (isAndroidTvError(err)) {
          return {
            device,
            adbInstalled,
            state: err.code,
            serial: deviceSerial(device),
            lastLaunch,
            error: err.message,
          };
        }
        throw err;
      }
      return {
        device,
        adbInstalled,
        state,
        serial: deviceSerial(device),
        lastLaunch,
        featureEnabled: config.androidTv.enabled && readServicesAndroidTv().featureEnabled,
      };
    },

    async connect(deviceId: string) {
      const device = getDeviceById(deviceId);
      await ensureReady(device);
      // Re-read in case ensureConnected pinned/discovered a new port.
      const fresh = getDeviceById(deviceId);
      const states = await adb.listDeviceStates();
      const serial = deviceSerial(fresh);
      const hostHit = findHostDeviceSerial(states, fresh.host);
      return {
        ok: true,
        state: states.get(serial) || hostHit?.state || 'device',
        serial,
        port: fresh.port,
      };
    },

    async providers(deviceId: string, refresh = false) {
      const device = getDeviceById(deviceId);
      await ensureReady(device);
      const pm = await getPackages(device, refresh);
      return listProviders().map((p) => ({
        key: p.key,
        displayName: p.displayName,
        packageName: p.packageName,
        installed: packageInstalled(pm, p.packageName),
      }));
    },

    async launch(deviceId: string, media: LaunchMediaInput): Promise<AndroidTvLaunchResult> {
      const device = getDeviceById(deviceId);
      const started = Date.now();
      try {
        await ensureReady(device);

        const providerKey = media.provider.trim().toLowerCase();
        const resolved =
          providerKey === 'jellyfin' || providerKey.replace(/\s+/g, '_') === 'jellyfin'
            ? await resolveJellyfinLaunch({ media: { ...media, provider: 'jellyfin' } })
            : await resolveStreaming({ media });

        const def = getProvider(resolved.provider);
        const pm = await getPackages(device, false);
        if (!packageInstalled(pm, resolved.packageName)) {
          const result = baseResult(device, {
            success: false,
            code: 'PACKAGE_NOT_INSTALLED',
            message: `${def.displayName} is not installed on ${device.name}.`,
            provider: def.key,
          });
          lastLaunch = { ...result, at: new Date().toISOString() };
          logOp({
            op: 'launch',
            deviceId: device.id,
            provider: def.key,
            mediaId: media.mediaId,
            code: result.code,
            durationMs: Date.now() - started,
          });
          return result;
        }

        const titleLabel = media.title?.trim() || 'title';

        if (resolved.provider === 'jellyfin' && media.jellyfinId && resolved.canOpenTitle) {
          const jf = await adb.startJellyfinItem(device, media.jellyfinId);
          logOp({
            op: 'startJellyfinItem',
            deviceId: device.id,
            mediaId: media.mediaId,
            jellyfinId: media.jellyfinId,
            exitCode: jf.exitCode,
            timedOut: jf.timedOut,
            ok: jf.ok,
          });
          if (jf.ok) {
            const result = baseResult(device, {
              success: true,
              code: 'TITLE_OPENED',
              message: `Opened ${titleLabel} in Jellyfin on ${device.name}.`,
              provider: 'jellyfin',
              deepLinkAttempted: true,
              appOpened: true,
              titleOpened: true,
              playbackConfirmed: false,
            });
            lastLaunch = { ...result, at: new Date().toISOString() };
            return result;
          }
        } else if (resolved.launchUrl && resolved.provider !== 'jellyfin') {
          const withPkg = await adb.startView(device, resolved.launchUrl, resolved.packageName);
          logOp({
            op: 'startView',
            deviceId: device.id,
            provider: def.key,
            mediaId: media.mediaId,
            url: redactUrl(resolved.launchUrl),
            withPackage: true,
            exitCode: withPkg.exitCode,
            timedOut: withPkg.timedOut,
            ok: withPkg.ok,
          });
          if (withPkg.ok) {
            const result = baseResult(device, {
              success: true,
              code: 'TITLE_OPENED',
              message: `Opened ${titleLabel} in ${def.displayName} on ${device.name}.`,
              provider: def.key,
              deepLinkAttempted: true,
              appOpened: true,
              titleOpened: true,
              playbackConfirmed: false,
            });
            lastLaunch = { ...result, at: new Date().toISOString() };
            return result;
          }

          const withoutPkg = await adb.startView(device, resolved.launchUrl);
          logOp({
            op: 'startView',
            deviceId: device.id,
            provider: def.key,
            mediaId: media.mediaId,
            url: redactUrl(resolved.launchUrl),
            withPackage: false,
            exitCode: withoutPkg.exitCode,
            timedOut: withoutPkg.timedOut,
            ok: withoutPkg.ok,
          });
          if (withoutPkg.ok) {
            const result = baseResult(device, {
              success: true,
              code: 'TITLE_OPENED',
              message: `Opened ${titleLabel} on ${device.name}.`,
              provider: def.key,
              deepLinkAttempted: true,
              appOpened: true,
              titleOpened: true,
              playbackConfirmed: false,
            });
            lastLaunch = { ...result, at: new Date().toISOString() };
            return result;
          }
        }

        const app = await adb.launchLeanbackApp(device, resolved.packageName);
        logOp({
          op: 'launchApp',
          deviceId: device.id,
          provider: def.key,
          mediaId: media.mediaId,
          exitCode: app.exitCode,
          timedOut: app.timedOut,
          ok: app.ok,
        });

        if (app.ok) {
          const result = baseResult(device, {
            success: true,
            code: 'APP_LAUNCHED_WITHOUT_DEEP_LINK',
            message: resolved.launchUrl
              ? `Opened ${def.displayName}, but this title could not be opened directly.`
              : `Opened ${def.displayName} on ${device.name}; no title link for this region.`,
            provider: def.key,
            deepLinkAttempted: Boolean(resolved.launchUrl),
            appOpened: true,
            titleOpened: false,
            playbackConfirmed: false,
          });
          lastLaunch = { ...result, at: new Date().toISOString() };
          return result;
        }

        const result = baseResult(device, {
          success: false,
          code: 'APP_LAUNCH_FAILED',
          message: `Failed to open ${def.displayName} on ${device.name}.`,
          provider: def.key,
          deepLinkAttempted: Boolean(resolved.launchUrl),
        });
        lastLaunch = { ...result, at: new Date().toISOString() };
        return result;
      } catch (err) {
        if (isAndroidTvError(err)) {
          const deviceFallback =
            (() => {
              try {
                return getDeviceById(deviceId);
              } catch {
                return getPreferredDevice();
              }
            })() || {
              id: deviceId,
              name: deviceId,
              host: '',
              port: 0,
              enabled: false,
            };
          const result = baseResult(deviceFallback, {
            success: false,
            code: err.code,
            message: err.message,
            provider: media.provider,
          });
          lastLaunch = { ...result, at: new Date().toISOString() };
          logOp({
            op: 'launch',
            deviceId,
            provider: media.provider,
            mediaId: media.mediaId,
            code: err.code,
            durationMs: Date.now() - started,
          });
          return result;
        }
        throw err;
      }
    },

    async remote(deviceId: string, action: RemoteAction) {
      const device = getDeviceById(deviceId);
      await ensureReady(device);
      await adb.sendRemote(device, action);
      return { ok: true, code: 'REMOTE_SENT' as const, action };
    },

    getPreferredDeviceId(): string | null {
      return getPreferredDevice()?.id || null;
    },
  };
}

export type LaunchCoordinator = ReturnType<typeof createLaunchCoordinator>;

let singleton: LaunchCoordinator | null = null;

export function getLaunchCoordinator(): LaunchCoordinator {
  if (!singleton) singleton = createLaunchCoordinator();
  return singleton;
}
