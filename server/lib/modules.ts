import fs from 'node:fs';
import { CONFIG_PATH, config } from '../config.js';

export type ModuleFlags = {
  homeAssistant: boolean;
  jellyfin: boolean;
  audiobookshelf: boolean;
  immich: boolean;
  cinema: boolean;
  deco: boolean;
  roku: boolean;
  androidTv: boolean;
  igdb: boolean;
};

type DeviceList = {
  enabled?: boolean;
  devices?: Array<{ enabled?: boolean }>;
};

function readServices(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function hasEnabledDevice(block: DeviceList | undefined): boolean {
  if (!block || block.enabled === false) return false;
  return (block.devices || []).some((device) => device.enabled !== false);
}

/** A module is on only when its env (and device config, if needed) is actually set. */
export function getModuleFlags(): ModuleFlags {
  const services = readServices();
  return {
    homeAssistant: Boolean(config.ha.url && config.ha.token),
    jellyfin: Boolean(config.jellyfin.url && config.jellyfin.apiKey),
    audiobookshelf: Boolean(config.audiobookshelf.url && config.audiobookshelf.apiKey),
    immich: Boolean(config.immich.url && config.immich.apiKey),
    cinema: Boolean(config.cinema.url),
    deco: Boolean(config.deco.url && config.deco.password),
    roku: hasEnabledDevice(services.roku as DeviceList | undefined),
    androidTv: hasEnabledDevice(services.androidTv as DeviceList | undefined),
    igdb: config.igdb.configured,
  };
}
