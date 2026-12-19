import fs from 'node:fs';
import { CONFIG_PATH } from '../config.js';

export type HomelabManagedService = {
  id: string;
  label: string;
  container: string;
  restart: string;
};

export type TheaterModeConfig = {
  enabled: boolean;
  brightnessPct: number;
  nightOnly: boolean;
  /** HA light entity ids keyed by area_id when registry area assignment is missing. */
  areaLights?: Record<string, string[]>;
};

export type AmbientLightingZoneConfig = {
  id: string;
  label: string;
  areaId?: string;
  mediaPlayerEntityIds?: string[];
  colorLightEntityIds?: string[];
};

export type AmbientLightingConfig = {
  enabled?: boolean;
  themedBrightnessPct?: number;
  relaxBrightnessPct?: number;
  zones?: AmbientLightingZoneConfig[];
};

export type HaFloorConfig = {
  label: string;
  areaIds: string[];
};

export type ServicesFile = Record<string, unknown> & {
  homelab?: { managedServices?: HomelabManagedService[] };
  automations?: {
    theaterMode?: TheaterModeConfig;
    ambientLighting?: AmbientLightingConfig;
  };
  homeAssistant?: {
    floors?: Record<string, HaFloorConfig>;
    castTargetEntityId?: string;
    lights?: string[];
    mediaPlayers?: string[];
  };
};

let cached: { at: number; raw: ServicesFile } | null = null;
const CACHE_MS = 5000;

export function readServicesFile(): ServicesFile {
  const now = Date.now();
  if (cached && now - cached.at < CACHE_MS) return cached.raw;
  const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
  cached = { at: now, raw };
  return raw;
}

export function readHomelabManagedServices(): HomelabManagedService[] {
  const list = readServicesFile().homelab?.managedServices;
  return Array.isArray(list) ? list : [];
}

export function readTheaterModeConfig(): TheaterModeConfig {
  const cfg = readServicesFile().automations?.theaterMode;
  const areaLights: Record<string, string[]> = {};
  if (cfg?.areaLights && typeof cfg.areaLights === 'object') {
    for (const [areaId, ids] of Object.entries(cfg.areaLights)) {
      if (!Array.isArray(ids)) continue;
      areaLights[areaId] = ids.filter((id) => typeof id === 'string' && id.startsWith('light.'));
    }
  }
  return {
    enabled: cfg?.enabled !== false,
    brightnessPct: Number(cfg?.brightnessPct ?? 10) || 10,
    nightOnly: cfg?.nightOnly !== false,
    areaLights,
  };
}

export function readHaFloorsConfig(): Record<string, HaFloorConfig> {
  return readServicesFile().homeAssistant?.floors || {};
}
