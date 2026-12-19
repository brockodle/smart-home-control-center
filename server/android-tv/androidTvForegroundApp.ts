import { config } from '../config.js';
import { haEntitiesForAndroidTvDevice } from '../lib/upNextLaunchExpectation.js';
import { createAndroidTvAdbService } from './androidTvAdbService.js';
import { getDeviceById, readServicesAndroidTv } from './androidTvDeviceRegistry.js';
import { ANDROID_TV_PROVIDERS } from './androidTvProviderRegistry.js';
import { createProcessRunner } from './processRunner.js';
import type { AndroidTvDeviceConfig } from './androidTvTypes.js';

const CACHE_TTL_MS = 8_000;

type FgCacheEntry = { at: number; pkg: string | null };

const fgCache = new Map<string, FgCacheEntry>();

let adbSingleton: ReturnType<typeof createAndroidTvAdbService> | null = null;

function adbService() {
  if (!adbSingleton) {
    adbSingleton = createAndroidTvAdbService(createProcessRunner());
  }
  return adbSingleton;
}

export function displayNameForPackage(packageName: string): string {
  for (const def of Object.values(ANDROID_TV_PROVIDERS)) {
    if (def.packageName === packageName) return def.displayName;
  }
  const last = packageName.split('.').pop() || packageName;
  return last.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function attrText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** HA Cast often reports `on` with empty app_* while a native app is open. */
export function needsAdbAppEnrichment(
  state: string,
  attrs?: { app_name?: unknown; app_id?: unknown; source?: unknown } | null
): boolean {
  if (state !== 'on' && state !== 'playing' && state !== 'paused') return false;
  return !(
    attrText(attrs?.app_name) ||
    attrText(attrs?.app_id) ||
    attrText(attrs?.source)
  );
}

/** Map HA media_player → configured Android TV device id. */
export function androidTvDeviceIdForHaEntity(entityId: string): string | null {
  const { devices } = readServicesAndroidTv();
  for (const d of devices) {
    if (!d.enabled) continue;
    if (haEntitiesForAndroidTvDevice(d.id).includes(entityId)) return d.id;
  }
  return null;
}

async function readForegroundCached(device: AndroidTvDeviceConfig): Promise<string | null> {
  const cached = fgCache.get(device.id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.pkg;
  let pkg: string | null = null;
  try {
    pkg = await adbService().getForegroundPackage(device);
  } catch {
    pkg = null;
  }
  fgCache.set(device.id, { at: Date.now(), pkg });
  return pkg;
}

export type EnrichableHaEntity = {
  entity_id: string;
  state: string;
  attributes?: {
    app_name?: unknown;
    app_id?: unknown;
    source?: unknown;
    [key: string]: unknown;
  };
};

/**
 * When Cast leaves app_* blank on an Android TV media_player, fill from ADB
 * foreground package so Now Playing can Identify native apps.
 */
export async function enrichHaEntitiesWithAdbApps(
  entities: EnrichableHaEntity[]
): Promise<void> {
  if (!config.androidTv.enabled) return;
  const { featureEnabled, devices } = readServicesAndroidTv();
  if (!featureEnabled || !devices.some((d) => d.enabled)) return;

  const jobs: Array<Promise<void>> = [];
  const seenDevices = new Set<string>();

  for (const e of entities) {
    if (!e.entity_id.startsWith('media_player.')) continue;
    if (!needsAdbAppEnrichment(e.state, e.attributes)) continue;
    const deviceId = androidTvDeviceIdForHaEntity(e.entity_id);
    if (!deviceId || seenDevices.has(deviceId)) continue;
    seenDevices.add(deviceId);

    jobs.push(
      (async () => {
        let device: AndroidTvDeviceConfig;
        try {
          device = getDeviceById(deviceId);
        } catch {
          return;
        }
        const pkg = await readForegroundCached(device);
        if (!pkg) return;
        const label = displayNameForPackage(pkg);
        for (const ent of entities) {
          if (androidTvDeviceIdForHaEntity(ent.entity_id) !== deviceId) continue;
          if (!needsAdbAppEnrichment(ent.state, ent.attributes)) continue;
          if (!ent.attributes) ent.attributes = {};
          ent.attributes.app_id = pkg;
          if (!attrText(ent.attributes.app_name)) ent.attributes.app_name = label;
        }
      })()
    );
  }

  if (jobs.length) await Promise.all(jobs);
}

/** Test helper — clear foreground package cache. */
export function clearForegroundAppCache(): void {
  fgCache.clear();
}
