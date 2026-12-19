import fs from 'node:fs';
import { config, DATA_DIR } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';
import { areaForEntity, devicesInArea, lightsInArea, listAreas } from './haRegistry.js';
import { readServicesFile, readTheaterModeConfig } from './servicesConfig.js';

type TheaterSession = {
  areaId: string;
  areaName: string | null;
  activatedAt: string;
  source: 'launch' | 'np' | 'manual';
  entityId: string;
};

const PATH = `${DATA_DIR}/theater-mode.json`;
const DEBOUNCE_MS = 30 * 60 * 1000;

function loadSessions(): TheaterSession[] {
  try {
    if (!fs.existsSync(PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

function saveSessions(rows: TheaterSession[]) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PATH, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
}

async function isNightTime(): Promise<boolean> {
  const cfg = readTheaterModeConfig();
  if (!cfg.nightOnly) return true;
  if (!config.ha.token) return fallbackNightLocal();
  const r = await upstreamJson(`${config.ha.url}/api/states/sun.sun`, {
    headers: haHeaders(),
  });
  const state = typeof r.data?.state === 'string' ? r.data.state : '';
  if (state === 'below_horizon') return true;
  if (state === 'above_horizon') return false;
  return fallbackNightLocal();
}

function fallbackNightLocal(now = new Date()): boolean {
  const h = now.getHours();
  return h >= 18 || h < 6;
}

async function dimLights(entityIds: string[], brightnessPct: number) {
  if (!config.ha.token || !entityIds.length) return;
  await upstreamJson(`${config.ha.url}/api/services/light/turn_on`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({
      entity_id: entityIds,
      brightness_pct: brightnessPct,
    }),
  });
}

async function fetchLightState(entityId: string) {
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  return (r.data || null) as { state?: string; attributes?: Record<string, unknown> } | null;
}

function isOnOffOnlyLight(attrs: Record<string, unknown> | undefined): boolean {
  const modes = attrs?.supported_color_modes;
  if (!Array.isArray(modes) || !modes.length) return false;
  return modes.length === 1 && modes[0] === 'onoff';
}

/** Keep dimmable white / brightness lights; skip on/off-only and unavailable. */
async function filterDimmableLights(entityIds: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of entityIds) {
    const st = await fetchLightState(id);
    if (!st || st.state === 'unavailable') continue;
    if (isOnOffOnlyLight(st.attributes)) continue;
    out.push(id);
  }
  return out;
}

async function resolveTheaterLights(areaId: string): Promise<string[]> {
  const cfg = readTheaterModeConfig();
  const fromRegistry = await lightsInArea(areaId);
  const configured = cfg.areaLights?.[areaId] || [];

  const globalConfigured: string[] = [];
  const globalIds = (readServicesFile().homeAssistant?.lights || []).filter(
    (id) => typeof id === 'string' && id.startsWith('light.')
  );
  for (const id of globalIds) {
    const { areaId: lightArea } = await areaForEntity(id);
    if (lightArea === areaId) globalConfigured.push(id);
  }

  return [...new Set([...fromRegistry, ...configured, ...globalConfigured])];
}

async function theaterLightsFailureReason(areaId: string, lights: string[]): Promise<string> {
  if (lights.length) return 'no_dimmable_lights';
  const devices = await devicesInArea(areaId);
  const pending = devices.filter((d) => {
    const model = String(d.model || '').toLowerCase();
    const name = String(d.name || d.name_by_user || '').toLowerCase();
    const looksLikeLight =
      model.includes('light') ||
      model.includes('dimmer') ||
      model.includes('lamp') ||
      model.includes('bulb') ||
      name.includes('light') ||
      name.includes('dimmer') ||
      name.includes('lamp') ||
      name.includes('bulb');
    return looksLikeLight || model.includes('unsupported');
  });
  if (pending.length) return 'lights_not_exposed_in_ha';
  return 'no_lights_in_area';
}

function recentlyActivated(areaId: string, sessions: TheaterSession[], now = Date.now()): boolean {
  const hit = sessions.find((s) => s.areaId === areaId);
  if (!hit) return false;
  return now - Date.parse(hit.activatedAt) < DEBOUNCE_MS;
}

export async function maybeEnterTheaterMode(input: {
  haEntityIds: string[];
  source: 'launch' | 'np' | 'manual';
  manual?: boolean;
}): Promise<{ applied: boolean; reason?: string; lights?: string[] }> {
  const cfg = readTheaterModeConfig();
  if (!cfg.enabled) return { applied: false, reason: 'disabled' };
  if (!config.ha.token) return { applied: false, reason: 'no_ha_token' };

  const entityId = input.haEntityIds.find((id) => id.startsWith('media_player.'));
  if (!entityId) return { applied: false, reason: 'no_media_player' };

  const { areaId, areaName } = await areaForEntity(entityId);
  if (!areaId) return { applied: false, reason: 'no_area' };

  const sessions = loadSessions();
  if (!input.manual && recentlyActivated(areaId, sessions)) {
    return { applied: false, reason: 'debounced' };
  }

  if (!input.manual && !(await isNightTime())) return { applied: false, reason: 'daytime' };

  const lights = await resolveTheaterLights(areaId);
  if (!lights.length) {
    return { applied: false, reason: await theaterLightsFailureReason(areaId, lights) };
  }

  const { excludeAmbientColorLights } = await import('./ambientLighting.js');
  const nonColorLights = await excludeAmbientColorLights(lights);
  const dimTargets = await filterDimmableLights(nonColorLights);
  if (!dimTargets.length) {
    return {
      applied: false,
      reason: nonColorLights.length ? 'only_color_lights' : await theaterLightsFailureReason(areaId, lights),
    };
  }

  await dimLights(dimTargets, cfg.brightnessPct);

  const next = sessions.filter((s) => s.areaId !== areaId);
  next.push({
    areaId,
    areaName,
    activatedAt: new Date().toISOString(),
    source: input.source,
    entityId,
  });
  saveSessions(next);

  console.log(
    JSON.stringify({
      scope: 'theater-mode',
      areaId,
      areaName,
      lights: dimTargets.length,
      source: input.source,
      entityId,
    })
  );

  return { applied: true, lights: dimTargets };
}

/** Manual theater mode for a specific HA area (skips night-only + debounce). */
export async function runTheaterModeForArea(areaId: string): Promise<{
  applied: boolean;
  reason?: string;
  lights?: string[];
}> {
  const cfg = readTheaterModeConfig();
  if (!cfg.enabled) return { applied: false, reason: 'disabled' };
  if (!config.ha.token) return { applied: false, reason: 'no_ha_token' };

  const lights = await resolveTheaterLights(areaId);
  if (!lights.length) {
    return { applied: false, reason: await theaterLightsFailureReason(areaId, lights) };
  }

  const reg = await listAreas();
  const areaName = reg.find((a) => a.area_id === areaId)?.name || null;

  const { excludeAmbientColorLights } = await import('./ambientLighting.js');
  const nonColorLights = await excludeAmbientColorLights(lights);
  const dimTargets = await filterDimmableLights(nonColorLights);
  if (!dimTargets.length) {
    return {
      applied: false,
      reason: nonColorLights.length ? 'only_color_lights' : await theaterLightsFailureReason(areaId, lights),
    };
  }

  await dimLights(dimTargets, cfg.brightnessPct);

  const sessions = loadSessions().filter((s) => s.areaId !== areaId);
  sessions.push({
    areaId,
    areaName,
    activatedAt: new Date().toISOString(),
    source: 'manual',
    entityId: 'manual',
  });
  saveSessions(sessions);

  console.log(
    JSON.stringify({
      scope: 'theater-mode',
      areaId,
      areaName,
      lights: dimTargets.length,
      source: 'manual',
    })
  );

  return { applied: true, lights: dimTargets };
}

export async function theaterModeForDeviceLaunch(deviceId: string): Promise<void> {
  const { haEntitiesForAndroidTvDevice } = await import('./upNextLaunchExpectation.js');
  const ids = haEntitiesForAndroidTvDevice(deviceId);
  await maybeEnterTheaterMode({ haEntityIds: ids, source: 'launch' }).catch(() => undefined);
}

export function isActiveMediaPlayback(st: {
  state?: string;
  attributes?: Record<string, unknown>;
}): boolean {
  const state = st.state || '';
  if (state === 'playing' || state === 'paused') return true;
  if (state !== 'on') return false;
  const attrs = st.attributes || {};
  return Boolean(
    attrs.media_title ||
      attrs.media_content_id ||
      attrs.app_name ||
      attrs.app_id ||
      attrs.source
  );
}

export function isJellyfinPlayingState(st: {
  state?: string;
  attributes?: Record<string, unknown>;
}): boolean {
  const app = String(st.attributes?.app_name || st.attributes?.app_id || st.attributes?.source || '').toLowerCase();
  if (app.includes('jellyfin')) return true;
  const title = String(st.attributes?.media_title || '').toLowerCase();
  if (st.state === 'playing' && title && app.includes('jellyfin')) return true;
  return false;
}

export async function maybeTheaterModeFromNowPlaying(st: {
  entity_id: string;
  state?: string;
  attributes?: Record<string, unknown>;
}): Promise<void> {
  if (!isActiveMediaPlayback(st)) return;
  await maybeEnterTheaterMode({
    haEntityIds: [st.entity_id],
    source: 'np',
  }).catch(() => undefined);
}
