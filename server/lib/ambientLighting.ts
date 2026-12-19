import { config } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';
import { areaForEntity, lightsInArea } from './haRegistry.js';
import {
  allConfiguredColorLights,
  readAmbientLightingConfig,
  zoneForMediaPlayer,
  type AmbientLightingZone,
} from './ambientLightingConfig.js';
import { sampleThemeFromImageUrl } from './posterThemeSampler.js';
import { resolveArtUrlForNowPlaying } from './nowPlayingMetaQuery.js';

type HaState = { state?: string; attributes?: Record<string, unknown> } | null;

const CALM_RELAX_PALETTE: Array<[number, number, number]> = [
  [255, 168, 92],
  [255, 132, 108],
  [126, 176, 255],
  [108, 196, 168],
  [196, 148, 220],
  [255, 196, 128],
];

let relaxCycleTimer: ReturnType<typeof setInterval> | null = null;
let relaxCycleIndex = 0;
let relaxCycleLights: string[] = [];
let lastThemedKey = '';

async function fetchHaState(entityId: string): Promise<HaState> {
  if (!config.ha.token) return null;
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  return (r.data || null) as HaState;
}

function isColorCapableLight(attrs: Record<string, unknown> | undefined): boolean {
  const modes = attrs?.supported_color_modes;
  if (!Array.isArray(modes)) return false;
  return modes.some((m) => m === 'rgb' || m === 'hs' || m === 'xy' || m === 'color_temp');
}

export async function filterColorCapableLights(entityIds: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of entityIds) {
    const st = await fetchHaState(id);
    if (st?.state === 'unavailable') continue;
    if (isColorCapableLight(st?.attributes)) out.push(id);
  }
  return out;
}

async function resolveZoneColorLights(zone: AmbientLightingZone): Promise<string[]> {
  if (zone.colorLightEntityIds.length) {
    return filterColorCapableLights(zone.colorLightEntityIds);
  }
  let areaId = zone.areaId || null;
  if (!areaId && zone.mediaPlayerEntityIds[0]) {
    const area = await areaForEntity(zone.mediaPlayerEntityIds[0]);
    areaId = area.areaId;
  }
  if (!areaId) return [];
  const lights = await lightsInArea(areaId);
  return filterColorCapableLights(lights);
}

export async function colorLightsForAreas(areaIds: string[]): Promise<string[]> {
  const cfg = readAmbientLightingConfig();
  const ids = new Set<string>();
  for (const zone of cfg.zones) {
    const zoneLights = await resolveZoneColorLights(zone);
    for (const id of zoneLights) ids.add(id);
  }
  for (const areaId of areaIds) {
    const lights = await filterColorCapableLights(await lightsInArea(areaId));
    for (const id of lights) ids.add(id);
  }
  return [...ids];
}

export async function setLightRgb(
  entityIds: string[],
  rgb: [number, number, number],
  brightnessPct: number,
  opts?: { transitionSec?: number }
) {
  if (!config.ha.token || !entityIds.length) return;
  await upstreamJson(`${config.ha.url}/api/services/light/turn_on`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({
      entity_id: entityIds,
      brightness_pct: brightnessPct,
      rgb_color: rgb,
      ...(opts?.transitionSec ? { transition: opts.transitionSec } : {}),
    }),
  });
}

export async function applyThemeToLights(
  entityIds: string[],
  colors: { primary: [number, number, number]; secondary: [number, number, number] },
  brightnessPct: number
) {
  if (!entityIds.length) return;
  if (entityIds.length === 1) {
    await setLightRgb(entityIds, colors.primary, brightnessPct, { transitionSec: 2 });
    return;
  }
  await Promise.allSettled(
    entityIds.map((entityId, index) =>
      setLightRgb(
        [entityId],
        index % 2 === 0 ? colors.primary : colors.secondary,
        brightnessPct,
        { transitionSec: 2 }
      )
    )
  );
}

export async function applyThemedAmbientForActiveNowPlaying(): Promise<{
  applied: boolean;
  reason?: string;
}> {
  const cfg = readAmbientLightingConfig();
  if (!cfg.enabled || !config.ha.token) return { applied: false, reason: 'disabled' };

  const { fetchHaPlayerStates, readHaMediaAllowlist, pickHaNowPlaying } = await import(
    './haMediaPlayers.js'
  );
  const { enrichHaEntitiesWithAdbApps } = await import('../android-tv/androidTvForegroundApp.js');
  const { enrichHaEntitiesWithRokuApps } = await import('../roku/rokuActiveAppEnrichment.js');

  const states = await fetchHaPlayerStates(async (rows) => {
    await enrichHaEntitiesWithAdbApps(rows);
    await enrichHaEntitiesWithRokuApps(rows);
  });
  const allow = readHaMediaAllowlist();
  const np = pickHaNowPlaying(
    states,
    allow,
    (st) => {
      if (st.state === 'unavailable' || st.state === 'off' || st.state === 'idle') return false;
      return st.state === 'playing' || st.state === 'paused' || st.state === 'on';
    },
    'up-next'
  );
  if (!np) return { applied: false, reason: 'no_now_playing' };
  return maybeThemedAmbientFromNowPlaying(np, { force: true });
}

export async function maybeThemedAmbientFromNowPlaying(
  np: {
    entity_id: string;
    state?: string;
    attributes?: Record<string, unknown>;
  },
  opts?: { force?: boolean }
): Promise<{ applied: boolean; reason?: string }> {
  const cfg = readAmbientLightingConfig();
  if (!cfg.enabled || !config.ha.token) return { applied: false, reason: 'disabled' };

  const zone = zoneForMediaPlayer(np.entity_id);
  if (!zone) return { applied: false, reason: 'no_zone' };

  const playing =
    np.state === 'playing' || np.state === 'paused' || np.state === 'on';
  if (!playing) return { applied: false, reason: 'not_playing' };

  const posterUrl = await resolveArtUrlForNowPlaying(np);
  if (!posterUrl) return { applied: false, reason: 'no_art' };

  const themedKey = `${np.entity_id}:${posterUrl}`;
  if (!opts?.force && themedKey === lastThemedKey) return { applied: false, reason: 'unchanged' };

  const theme = await sampleThemeFromImageUrl(posterUrl);
  if (!theme) return { applied: false, reason: 'sample_failed' };

  const lights = await resolveZoneColorLights(zone);
  if (!lights.length) return { applied: false, reason: 'no_color_lights' };

  await applyThemeToLights(
    lights,
    { primary: theme.accentRgb, secondary: theme.accentDeepRgb },
    cfg.themedBrightnessPct
  );
  lastThemedKey = themedKey;

  console.log(
    JSON.stringify({
      scope: 'ambient-lighting',
      mode: 'themed',
      zone: zone.id,
      entityId: np.entity_id,
      lights: lights.length,
      accent: theme.accent,
    })
  );

  return { applied: true };
}

export function stopRelaxAmbientCycle() {
  if (relaxCycleTimer) clearInterval(relaxCycleTimer);
  relaxCycleTimer = null;
  relaxCycleLights = [];
  relaxCycleIndex = 0;
}

export async function startRelaxAmbientCycle(areaIds: string[]) {
  const cfg = readAmbientLightingConfig();
  if (!cfg.enabled || !config.ha.token) return;

  const lights = await colorLightsForAreas(areaIds);
  if (!lights.length) return;

  stopRelaxAmbientCycle();
  relaxCycleLights = lights;

  const tick = async () => {
    const rgb = CALM_RELAX_PALETTE[relaxCycleIndex % CALM_RELAX_PALETTE.length];
    relaxCycleIndex += 1;
    try {
      await setLightRgb(relaxCycleLights, rgb, cfg.relaxBrightnessPct, { transitionSec: 30 });
    } catch {
      /* ignore cycle failures */
    }
  };

  await tick();
  relaxCycleTimer = setInterval(() => {
    void tick();
  }, 45_000);
}

export function isAmbientColorLight(entityId: string): boolean {
  return allConfiguredColorLights().includes(entityId);
}

export async function isAmbientColorLightResolved(entityId: string): Promise<boolean> {
  if (isAmbientColorLight(entityId)) return true;
  const cfg = readAmbientLightingConfig();
  for (const zone of cfg.zones) {
    const lights = await resolveZoneColorLights(zone);
    if (lights.includes(entityId)) return true;
  }
  return false;
}

export async function excludeAmbientColorLights(entityIds: string[]): Promise<string[]> {
  const ambient = new Set<string>();
  for (const id of entityIds) {
    if (await isAmbientColorLightResolved(id)) ambient.add(id);
  }
  return entityIds.filter((id) => !ambient.has(id));
}
