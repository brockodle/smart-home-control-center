import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import {
  isSafeToken,
  isValidLanHost,
  isValidPort,
} from './androidTvValidation.js';

export const WIFI_DEBUG_PATH = path.join(DATA_DIR, 'android-tv-wifi-debug.json');

export type WifiDebugDeviceOverlay = {
  host?: string;
  port?: number;
  pairingHost?: string;
  pairingPort?: number;
  /**
   * Last-seen `adb mdns services` instance name for this TV (e.g. `adb-XXXX-conn`).
   * Survives DHCP IP changes so we can rematch the same box.
   */
  mdnsName?: string;
  /** One-time wireless debugging pairing code — never returned to clients. */
  pairingCode?: string;
  updatedAt?: string;
};

export type WifiDebugFile = {
  devices: Record<string, WifiDebugDeviceOverlay>;
};

export type WifiDebugPublic = {
  host: string;
  port: number;
  pairingHost: string;
  pairingPort: number | null;
  pairingCodeSet: boolean;
  updatedAt: string | null;
};

export type WifiDebugPatch = {
  host?: string;
  port?: number;
  pairingHost?: string;
  pairingPort?: number | null;
  /** Pass string to set; omit to leave; empty string to clear. */
  pairingCode?: string | null;
};

function ensureDataDir() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

export function loadWifiDebugFile(): WifiDebugFile {
  try {
    const raw = JSON.parse(fs.readFileSync(WIFI_DEBUG_PATH, 'utf8')) as WifiDebugFile;
    if (!raw || typeof raw !== 'object' || !raw.devices || typeof raw.devices !== 'object') {
      return { devices: {} };
    }
    const devices: Record<string, WifiDebugDeviceOverlay> = {};
    for (const [id, entry] of Object.entries(raw.devices)) {
      if (!isSafeToken(id) || !entry || typeof entry !== 'object') continue;
      const cleaned: WifiDebugDeviceOverlay = {};
      if (typeof entry.host === 'string' && isValidLanHost(entry.host)) cleaned.host = entry.host;
      if (entry.port != null && isValidPort(Number(entry.port))) cleaned.port = Number(entry.port);
      if (typeof entry.pairingHost === 'string' && isValidLanHost(entry.pairingHost)) {
        cleaned.pairingHost = entry.pairingHost;
      }
      if (entry.pairingPort != null && isValidPort(Number(entry.pairingPort))) {
        cleaned.pairingPort = Number(entry.pairingPort);
      }
      if (typeof entry.mdnsName === 'string' && isValidMdnsName(entry.mdnsName)) {
        cleaned.mdnsName = entry.mdnsName.trim();
      }
      if (typeof entry.pairingCode === 'string' && isValidPairingCode(entry.pairingCode)) {
        cleaned.pairingCode = entry.pairingCode.trim();
      }
      if (typeof entry.updatedAt === 'string') cleaned.updatedAt = entry.updatedAt;
      devices[id] = cleaned;
    }
    return { devices };
  } catch {
    return { devices: {} };
  }
}

export function saveWifiDebugFile(file: WifiDebugFile): void {
  ensureDataDir();
  const tmp = `${WIFI_DEBUG_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, WIFI_DEBUG_PATH);
  try {
    fs.chmodSync(WIFI_DEBUG_PATH, 0o600);
  } catch {
    /* ignore */
  }
}

/** Android wireless-debug codes are typically 6 digits; allow 4–8 digits. */
export function isValidPairingCode(code: string): boolean {
  return /^\d{4,8}$/.test(String(code || '').trim());
}

/** Instance labels from `adb mdns services` (no spaces / shell metacharacters). */
export function isValidMdnsName(name: string): boolean {
  return /^[A-Za-z0-9._-]{1,128}$/.test(String(name || '').trim());
}

export function getWifiDebugOverlay(deviceId: string): WifiDebugDeviceOverlay | null {
  if (!isSafeToken(deviceId)) return null;
  return loadWifiDebugFile().devices[deviceId] || null;
}

export function upsertWifiDebug(
  deviceId: string,
  patch: WifiDebugPatch
): WifiDebugDeviceOverlay {
  if (!isSafeToken(deviceId)) {
    throw new Error('Invalid device id');
  }
  const file = loadWifiDebugFile();
  const prev = file.devices[deviceId] || {};
  const next: WifiDebugDeviceOverlay = { ...prev };

  if (patch.host !== undefined) {
    const host = String(patch.host || '').trim();
    if (!isValidLanHost(host)) throw new Error('Invalid connect host');
    next.host = host;
  }
  if (patch.port !== undefined) {
    const port = Number(patch.port);
    if (!isValidPort(port)) throw new Error('Invalid connect port');
    next.port = port;
  }
  if (patch.pairingHost !== undefined) {
    const host = String(patch.pairingHost || '').trim();
    if (!host) {
      delete next.pairingHost;
    } else if (!isValidLanHost(host)) {
      throw new Error('Invalid pairing host');
    } else {
      next.pairingHost = host;
    }
  }
  if (patch.pairingPort !== undefined) {
    if (patch.pairingPort == null) {
      delete next.pairingPort;
    } else {
      const port = Number(patch.pairingPort);
      if (!isValidPort(port)) throw new Error('Invalid pairing port');
      next.pairingPort = port;
    }
  }
  if (patch.pairingCode !== undefined) {
    if (patch.pairingCode == null || String(patch.pairingCode).trim() === '') {
      delete next.pairingCode;
    } else {
      const code = String(patch.pairingCode).trim();
      if (!isValidPairingCode(code)) throw new Error('Invalid pairing code');
      next.pairingCode = code;
    }
  }

  next.updatedAt = new Date().toISOString();
  file.devices[deviceId] = next;
  saveWifiDebugFile(file);
  return next;
}

/** Update overlay connect port (e.g. after pin-to-5555) without touching pairing fields. */
export function syncWifiDebugConnectPort(deviceId: string, port: number): void {
  syncWifiDebugConnectEndpoint(deviceId, { port });
}

/**
 * Persist discovered/pinned connect host and/or port (and optional mDNS name).
 * When host changes, keep pairingHost in sync if it was unset or matched the old host.
 */
export function syncWifiDebugConnectEndpoint(
  deviceId: string,
  endpoint: { host?: string; port?: number; mdnsName?: string }
): void {
  if (!isSafeToken(deviceId)) return;
  const host =
    endpoint.host !== undefined
      ? String(endpoint.host || '').trim()
      : undefined;
  const port = endpoint.port !== undefined ? Number(endpoint.port) : undefined;
  const mdnsName =
    endpoint.mdnsName !== undefined
      ? String(endpoint.mdnsName || '').trim()
      : undefined;
  if (host !== undefined && !isValidLanHost(host)) return;
  if (port !== undefined && !isValidPort(port)) return;
  if (mdnsName !== undefined && mdnsName !== '' && !isValidMdnsName(mdnsName)) return;
  if (host === undefined && port === undefined && mdnsName === undefined) return;

  const file = loadWifiDebugFile();
  const prev = file.devices[deviceId] || {};
  const next: WifiDebugDeviceOverlay = { ...prev };
  let changed = false;

  if (host !== undefined && host !== prev.host) {
    const oldHost = prev.host;
    next.host = host;
    if (!prev.pairingHost || prev.pairingHost === oldHost) {
      next.pairingHost = host;
    }
    changed = true;
  }
  if (port !== undefined && port !== prev.port) {
    next.port = port;
    changed = true;
  }
  if (mdnsName !== undefined) {
    if (mdnsName === '') {
      if (prev.mdnsName) {
        delete next.mdnsName;
        changed = true;
      }
    } else if (mdnsName !== prev.mdnsName) {
      next.mdnsName = mdnsName;
      changed = true;
    }
  }
  if (!changed) return;
  next.updatedAt = new Date().toISOString();
  file.devices[deviceId] = next;
  saveWifiDebugFile(file);
}

export function clearWifiDebugPairingCode(deviceId: string): void {
  if (!isSafeToken(deviceId)) return;
  const file = loadWifiDebugFile();
  const prev = file.devices[deviceId];
  if (!prev?.pairingCode) return;
  const next = { ...prev };
  delete next.pairingCode;
  next.updatedAt = new Date().toISOString();
  file.devices[deviceId] = next;
  saveWifiDebugFile(file);
}

export function toWifiDebugPublic(
  deviceId: string,
  base: { host: string; port: number }
): WifiDebugPublic {
  const overlay = getWifiDebugOverlay(deviceId);
  const host = overlay?.host && isValidLanHost(overlay.host) ? overlay.host : base.host;
  const port =
    overlay?.port != null && isValidPort(overlay.port) ? overlay.port : base.port;
  const pairingHost =
    overlay?.pairingHost && isValidLanHost(overlay.pairingHost)
      ? overlay.pairingHost
      : host;
  return {
    host,
    port,
    pairingHost,
    pairingPort: overlay?.pairingPort != null && isValidPort(overlay.pairingPort)
      ? overlay.pairingPort
      : null,
    pairingCodeSet: Boolean(overlay?.pairingCode),
    updatedAt: overlay?.updatedAt || null,
  };
}
