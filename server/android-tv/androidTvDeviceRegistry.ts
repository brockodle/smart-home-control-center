import fs from 'node:fs';
import { CONFIG_PATH } from '../config.js';
import { AndroidTvError } from './androidTvErrors.js';
import type { AndroidTvDeviceConfig } from './androidTvTypes.js';
import { getWifiDebugOverlay, syncWifiDebugConnectEndpoint } from './androidTvWifiDebugStore.js';
import { isSafeToken, isValidLanHost, isValidPort } from './androidTvValidation.js';

export { isSafeToken, isValidLanHost, isValidPort } from './androidTvValidation.js';

type ServicesFile = {
  preferredTv?: string;
  androidTv?: {
    enabled?: boolean;
    preferredProviderIds?: string[];
    devices?: Array<{
      id?: string;
      name?: string;
      host?: string;
      port?: number;
      enabled?: boolean;
    }>;
  };
};

/** Apply DATA_DIR Wi-Fi debug overlays (host/port) onto catalog devices. */
export function applyWifiDebugOverlay(device: AndroidTvDeviceConfig): AndroidTvDeviceConfig {
  const overlay = getWifiDebugOverlay(device.id);
  if (!overlay) return device;
  const host =
    overlay.host && isValidLanHost(overlay.host) ? overlay.host : device.host;
  const port =
    overlay.port != null && isValidPort(overlay.port) ? overlay.port : device.port;
  if (host === device.host && port === device.port) return device;
  return { ...device, host, port };
}

export function readServicesAndroidTv(): {
  preferredTv: string | null;
  featureEnabled: boolean;
  preferredProviderIds: string[];
  devices: AndroidTvDeviceConfig[];
} {
  let raw: ServicesFile = {};
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
  } catch {
    raw = {};
  }
  const devices: AndroidTvDeviceConfig[] = [];
  for (const d of raw.androidTv?.devices || []) {
    if (!d?.id || !d.name || !d.host || d.port == null) continue;
    if (!isSafeToken(d.id) || !isSafeToken(d.name)) continue;
    if (!isValidLanHost(d.host) || !isValidPort(Number(d.port))) continue;
    devices.push(
      applyWifiDebugOverlay({
        id: d.id,
        name: d.name,
        host: d.host,
        port: Number(d.port),
        enabled: d.enabled !== false,
      })
    );
  }
  return {
    preferredTv: raw.preferredTv || devices[0]?.id || null,
    featureEnabled: raw.androidTv?.enabled !== false,
    preferredProviderIds: Array.isArray(raw.androidTv?.preferredProviderIds)
      ? raw.androidTv!.preferredProviderIds!.filter((x) => typeof x === 'string')
      : [],
    devices,
  };
}

export function getDeviceById(deviceId: string): AndroidTvDeviceConfig {
  if (!isSafeToken(deviceId)) {
    throw new AndroidTvError('INVALID_REQUEST', 'Invalid device id', 400);
  }
  const { devices } = readServicesAndroidTv();
  const device = devices.find((d) => d.id === deviceId);
  if (!device || !device.enabled) {
    throw new AndroidTvError(
      'ADB_DEVICE_NOT_CONFIGURED',
      `Android TV device “${deviceId}” is not configured.`,
      404
    );
  }
  return device;
}

export function getPreferredDevice(): AndroidTvDeviceConfig | null {
  const { preferredTv, devices } = readServicesAndroidTv();
  if (preferredTv) {
    const pref = devices.find((d) => d.id === preferredTv && d.enabled);
    if (pref) return pref;
  }
  return devices.find((d) => d.enabled) || null;
}

export function deviceSerial(device: AndroidTvDeviceConfig): string {
  return `${device.host}:${device.port}`;
}

/** Persist a discovered/pinned ADB port so Health + launches survive restarts. */
export function updateDevicePort(deviceId: string, port: number): AndroidTvDeviceConfig | null {
  return updateDeviceEndpoint(deviceId, { port });
}

/** Persist discovered/pinned connect host and/or port (+ optional mDNS name). */
export function updateDeviceEndpoint(
  deviceId: string,
  endpoint: { host?: string; port?: number; mdnsName?: string }
): AndroidTvDeviceConfig | null {
  if (!isSafeToken(deviceId)) return null;
  if (endpoint.host !== undefined && !isValidLanHost(endpoint.host)) return null;
  if (endpoint.port !== undefined && !isValidPort(endpoint.port)) return null;
  // Prefer DATA_DIR overlay so deploy resets of services.json do not wipe the pin.
  syncWifiDebugConnectEndpoint(deviceId, endpoint);
  let raw: ServicesFile = {};
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
  } catch {
    return getDeviceById(deviceId);
  }
  const devices = raw.androidTv?.devices;
  if (!Array.isArray(devices)) return getDeviceById(deviceId);
  const target = devices.find((d) => d?.id === deviceId);
  if (!target) return getDeviceById(deviceId);
  let mirrored = false;
  if (endpoint.host !== undefined && target.host !== endpoint.host) {
    target.host = endpoint.host;
    mirrored = true;
  }
  if (endpoint.port !== undefined && Number(target.port) !== endpoint.port) {
    target.port = endpoint.port;
    mirrored = true;
  }
  if (mirrored) {
    try {
      fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    } catch {
      /* overlay already saved */
    }
  }
  return getDeviceById(deviceId);
}

/** Prefer an already-connected serial for this LAN host (port may have changed). */
export function findHostDeviceSerial(
  states: Map<string, string>,
  host: string
): { serial: string; state: string; port: number } | null {
  let best: { serial: string; state: string; port: number } | null = null;
  const prefix = `${host}:`;
  for (const [serial, state] of states) {
    if (!serial.startsWith(prefix)) continue;
    const port = Number(serial.slice(prefix.length));
    if (!isValidPort(port)) continue;
    const hit = { serial, state, port };
    if (state === 'device') return hit;
    if (!best) best = hit;
  }
  return best;
}
