import { Router } from 'express';
import fs from 'node:fs';
import { CONFIG_PATH, config } from '../config.js';
import { probe } from '../lib/http.js';
import { getContainerHealth, getHostHealth } from '../lib/homelab.js';
import { createProcessRunner } from '../android-tv/processRunner.js';
import { readServicesAndroidTv, getPreferredDevice, deviceSerial } from '../android-tv/androidTvDeviceRegistry.js';
import { getLastLaunch } from '../android-tv/androidTvLaunchCoordinator.js';
import { wifiDebugEditableForRequest } from '../android-tv/androidTvWifiDebugAccess.js';
import { toWifiDebugPublic } from '../android-tv/androidTvWifiDebugStore.js';
import { maintenanceStatusForClient, noteMaintenanceProbeFail, noteMaintenanceProbeOk } from '../lib/maintenanceWindow.js';
import { sanitizeServicesConfigForClient } from '../lib/voiceAssistantsConfig.js';
import { createRokuEcpClient } from '../roku/rokuEcpClient.js';
import { getPreferredRokuDevice, readServicesRoku } from '../roku/rokuDeviceRegistry.js';
import { isRokuError } from '../roku/rokuErrors.js';
import { getModuleFlags } from '../lib/modules.js';

export const healthRouter = Router();

const notConfigured = { ok: false, status: 0, error: 'not configured' };

healthRouter.get('/', async (_req, res) => {
  const modules = getModuleFlags();
  const [ha, jellyfin, audiobookshelf, immich, cinema, deco, auth] = await Promise.all([
    modules.homeAssistant ? probe(`${config.ha.url}/api/`) : Promise.resolve(notConfigured),
    modules.jellyfin ? probe(`${config.jellyfin.url}/System/Info/Public`) : Promise.resolve(notConfigured),
    modules.audiobookshelf
      ? probe(`${config.audiobookshelf.url}/ping`)
      : Promise.resolve(notConfigured),
    modules.immich ? probe(`${config.immich.url}/api/server/ping`) : Promise.resolve(notConfigured),
    modules.cinema ? probe(`${config.cinema.url}/api/health`) : Promise.resolve(notConfigured),
    modules.deco ? probe(`${config.deco.url}/`) : Promise.resolve(notConfigured),
    config.auth.apiUrl ? probe(`${config.auth.apiUrl}/health`) : Promise.resolve(notConfigured),
  ]);

  const allOk =
    (!modules.homeAssistant || ha.ok || ha.status === 401 || ha.status === 403) &&
    (!modules.jellyfin || jellyfin.ok) &&
    (!modules.immich || immich.ok) &&
    (!modules.cinema || cinema.ok);

  if (allOk) noteMaintenanceProbeOk();
  else if (maintenanceStatusForClient()?.active) noteMaintenanceProbeFail();

  const haHint =
    ha.status === 403
      ? 'HA returned 403 — clear ip_bans.yaml on the HA host if this Pi was banned'
      : undefined;

  const svc = readServicesAndroidTv();
  const preferred = getPreferredDevice();
  let adbInstalled = false;
  try {
    const runner = createProcessRunner();
    const ver = await runner.run(config.androidTv.adbExecutable, ['version'], { timeoutMs: 3000 });
    adbInstalled = ver.exitCode === 0 && !ver.timedOut;
  } catch {
    adbInstalled = false;
  }
  const last = getLastLaunch();
  const wifiDebugEditable = wifiDebugEditableForRequest(_req);

  const rokuSvc = readServicesRoku();
  const preferredRoku = getPreferredRokuDevice();
  let rokuReachable = false;
  let rokuLimited = false;
  let rokuError: string | undefined;
  if (preferredRoku && config.roku.enabled && rokuSvc.featureEnabled) {
    try {
      const ecp = createRokuEcpClient();
      await ecp.deviceInfo(preferredRoku);
      rokuReachable = true;
      try {
        await ecp.listApps(preferredRoku);
      } catch (err) {
        if (isRokuError(err) && err.code === 'ROKU_LIMITED_MODE') rokuLimited = true;
      }
    } catch (err) {
      rokuError = err instanceof Error ? err.message : String(err);
    }
  }

  res.json({
    ok: true,
    maintenance: maintenanceStatusForClient(),
    services: {
      homeAssistant: {
        ...ha,
        ok: Boolean(ha.ok || ha.status === 401 || ha.status === 403),
        configured: modules.homeAssistant,
        hint: haHint,
      },
      jellyfin: { ...jellyfin, configured: modules.jellyfin },
      audiobookshelf: {
        ...audiobookshelf,
        configured: modules.audiobookshelf,
      },
      immich: { ...immich, configured: modules.immich },
      cinema: { ...cinema, configured: modules.cinema },
      deco: { ...deco, configured: modules.deco },
      auth: {
        ...auth,
        configured: config.auth.configured,
        apiUrl: config.auth.apiUrl,
      },
      roku: {
        ok:
          config.roku.enabled &&
          rokuSvc.featureEnabled &&
          Boolean(preferredRoku) &&
          rokuReachable &&
          !rokuLimited,
        configured: Boolean(preferredRoku),
        enabled: config.roku.enabled && rokuSvc.featureEnabled,
        preferredTv: rokuSvc.preferredTv,
        reachable: rokuReachable,
        limitedMode: rokuLimited,
        error: rokuError,
        hint: rokuLimited
          ? 'Control by mobile apps is Limited — set to Enabled on the Roku (Settings → System → Advanced → Control by mobile apps)'
          : !rokuReachable && preferredRoku
            ? `Cannot reach ${preferredRoku.name} at ${preferredRoku.host}:${preferredRoku.port}`
            : undefined,
        devices: rokuSvc.devices.map((d) => ({
          id: d.id,
          name: d.name,
          host: d.host,
          port: d.port,
          enabled: d.enabled,
          preferred: preferredRoku?.id === d.id,
          haEntityIds: d.haEntityIds,
        })),
        device: preferredRoku
          ? {
              id: preferredRoku.id,
              name: preferredRoku.name,
              host: preferredRoku.host,
              port: preferredRoku.port,
            }
          : null,
      },
      androidTv: {
        ok: config.androidTv.enabled && svc.featureEnabled && adbInstalled && Boolean(preferred),
        configured: Boolean(preferred),
        enabled: config.androidTv.enabled && svc.featureEnabled,
        adbInstalled,
        adbExecutable: config.androidTv.adbExecutable,
        preferredTv: svc.preferredTv,
        wifiDebugEditable,
        devices: svc.devices.map((d) => ({
          id: d.id,
          name: d.name,
          host: d.host,
          port: d.port,
          enabled: d.enabled,
          serial: deviceSerial(d),
          preferred: preferred?.id === d.id,
          wifiDebug: wifiDebugEditable
            ? toWifiDebugPublic(d.id, { host: d.host, port: d.port })
            : undefined,
        })),
        device: preferred
          ? {
              id: preferred.id,
              name: preferred.name,
              host: preferred.host,
              port: preferred.port,
              serial: deviceSerial(preferred),
            }
          : null,
        lastLaunch: last
          ? {
              at: last.at,
              code: last.code,
              success: last.success,
              message: last.message,
              provider: last.provider,
              appOpened: last.appOpened,
              titleOpened: last.titleOpened,
              playbackConfirmed: last.playbackConfirmed,
            }
          : null,
      },
      igdb: {
        ok: config.igdb.configured,
        configured: config.igdb.configured,
      },
    },
  });
});

healthRouter.get('/config', (_req, res) => {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as Record<string, unknown>;
    res.json({
      ...sanitizeServicesConfigForClient(raw),
      modules: getModuleFlags(),
    });
  } catch (err) {
    res.json({ modules: getModuleFlags() });
  }
});

healthRouter.get('/host', async (_req, res) => {
  try {
    res.json(await getHostHealth());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

healthRouter.get('/containers', async (_req, res) => {
  try {
    res.json(await getContainerHealth());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
