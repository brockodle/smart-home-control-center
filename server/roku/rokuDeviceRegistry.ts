import fs from 'node:fs';
import { CONFIG_PATH } from '../config.js';
import { isSafeToken, isValidLanHost, isValidPort } from '../android-tv/androidTvValidation.js';
import { RokuError } from './rokuErrors.js';
import type { RokuDeviceConfig } from './rokuTypes.js';

export { isSafeToken, isValidLanHost, isValidPort };

type ServicesFile = {
  preferredTv?: string;
  roku?: {
    enabled?: boolean;
    devices?: Array<{
      id?: string;
      name?: string;
      host?: string;
      port?: number;
      enabled?: boolean;
      haEntityIds?: string[];
    }>;
  };
};

export function readServicesRoku(): {
  preferredTv: string | null;
  featureEnabled: boolean;
  devices: RokuDeviceConfig[];
} {
  let raw: ServicesFile = {};
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
  } catch {
    raw = {};
  }
  const devices: RokuDeviceConfig[] = [];
  for (const d of raw.roku?.devices || []) {
    if (!d?.id || !d.name || !d.host || d.port == null) continue;
    if (!isSafeToken(d.id) || !isSafeToken(d.name)) continue;
    if (!isValidLanHost(d.host) || !isValidPort(Number(d.port))) continue;
    const haEntityIds = Array.isArray(d.haEntityIds)
      ? d.haEntityIds.map(String).filter((id) => id.startsWith('media_player.'))
      : [`media_player.${d.id.replace(/-/g, '_')}`];
    devices.push({
      id: d.id,
      name: d.name,
      host: d.host,
      port: Number(d.port),
      enabled: d.enabled !== false,
      haEntityIds,
    });
  }
  return {
    preferredTv: raw.preferredTv || null,
    featureEnabled: raw.roku?.enabled !== false,
    devices,
  };
}

export function getRokuDeviceById(deviceId: string): RokuDeviceConfig {
  if (!isSafeToken(deviceId)) {
    throw new RokuError('INVALID_REQUEST', 'Invalid device id', 400);
  }
  const { devices } = readServicesRoku();
  const device = devices.find((d) => d.id === deviceId);
  if (!device || !device.enabled) {
    throw new RokuError(
      'ROKU_DEVICE_NOT_CONFIGURED',
      `Roku device “${deviceId}” is not configured.`,
      404
    );
  }
  return device;
}

export function getPreferredRokuDevice(): RokuDeviceConfig | null {
  const { preferredTv, devices } = readServicesRoku();
  if (preferredTv) {
    const pref = devices.find((d) => d.id === preferredTv && d.enabled);
    if (pref) return pref;
  }
  return devices.find((d) => d.enabled) || null;
}

export function haEntitiesForRokuDevice(deviceId: string): string[] {
  try {
    return getRokuDeviceById(deviceId).haEntityIds;
  } catch {
    const id = deviceId.toLowerCase();
    if (id.includes('rock-u') || id.includes('rock_u')) {
      return ['media_player.game_room_rock_u'];
    }
    return [`media_player.${id.replace(/-/g, '_')}`];
  }
}
