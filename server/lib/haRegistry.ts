import { haWsCommands } from './haWsClient.js';
import { readHaFloorsConfig } from './servicesConfig.js';

type AreaRow = {
  area_id: string;
  name: string;
  floor_id?: string | null;
};

type EntityRow = {
  entity_id: string;
  area_id?: string | null;
  platform?: string;
  device_id?: string | null;
};

type DeviceRow = {
  id: string;
  area_id?: string | null;
  name?: string | null;
  name_by_user?: string | null;
  model?: string | null;
};

type FloorRow = {
  floor_id: string;
  name: string;
};

type RegistryCache = {
  at: number;
  areas: AreaRow[];
  entities: EntityRow[];
  devices: DeviceRow[];
  floors: FloorRow[];
};

const CACHE_MS = 5 * 60 * 1000;
let cache: RegistryCache | null = null;

/** Entity area may live on the entity or its parent device in HA. */
export function resolveEntityAreaId(
  entity: Pick<EntityRow, 'area_id' | 'device_id'>,
  deviceAreaById: Map<string, string | null | undefined>
): string | null {
  if (entity.area_id) return entity.area_id;
  if (entity.device_id) return deviceAreaById.get(entity.device_id) ?? null;
  return null;
}

async function fetchRegistry(): Promise<RegistryCache> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_MS) return cache;

  const data = await haWsCommands([
    { key: 'areas', type: 'config/area_registry/list' },
    { key: 'entities', type: 'config/entity_registry/list' },
    { key: 'floors', type: 'config/floor_registry/list' },
    { key: 'devices', type: 'config/device_registry/list' },
  ]).catch(() => ({
    areas: [],
    entities: [],
    floors: [],
    devices: [],
  }));

  cache = {
    at: now,
    areas: Array.isArray(data.areas) ? (data.areas as AreaRow[]) : [],
    entities: Array.isArray(data.entities) ? (data.entities as EntityRow[]) : [],
    devices: Array.isArray(data.devices) ? (data.devices as DeviceRow[]) : [],
    floors: Array.isArray(data.floors) ? (data.floors as FloorRow[]) : [],
  };
  return cache;
}

export function invalidateHaRegistryCache() {
  cache = null;
}

export async function listAreas(): Promise<AreaRow[]> {
  const reg = await fetchRegistry();
  return reg.areas.slice().sort((a, b) => a.name.localeCompare(b.name));
}

export async function listFloors(): Promise<
  Array<{ id: string; label: string; areaIds: string[] }>
> {
  const reg = await fetchRegistry();
  const configFloors = readHaFloorsConfig();
  const out: Array<{ id: string; label: string; areaIds: string[] }> = [];

  if (reg.floors.length) {
    for (const f of reg.floors) {
      const areaIds = reg.areas.filter((a) => a.floor_id === f.floor_id).map((a) => a.area_id);
      out.push({ id: f.floor_id, label: f.name, areaIds });
    }
  }

  for (const [id, floor] of Object.entries(configFloors)) {
    if (out.some((f) => f.id === id)) continue;
    const areaIds =
      floor.areaIds?.length > 0 ? floor.areaIds : reg.areas.map((a) => a.area_id);
    out.push({ id, label: floor.label || id, areaIds });
  }

  return out;
}

export async function areaForEntity(entityId: string): Promise<{
  areaId: string | null;
  areaName: string | null;
}> {
  const reg = await fetchRegistry();
  const deviceArea = new Map(reg.devices.map((d) => [d.id, d.area_id]));
  const row = reg.entities.find((e) => e.entity_id === entityId);
  if (!row) return { areaId: null, areaName: null };
  const areaId = resolveEntityAreaId(row, deviceArea);
  if (!areaId) return { areaId: null, areaName: null };
  const area = reg.areas.find((a) => a.area_id === areaId);
  return { areaId, areaName: area?.name || null };
}

export async function entitiesInArea(areaId: string, domain?: string): Promise<string[]> {
  const reg = await fetchRegistry();
  const deviceArea = new Map(reg.devices.map((d) => [d.id, d.area_id]));
  return reg.entities
    .filter((e) => {
      if (domain && !e.entity_id.startsWith(`${domain}.`)) return false;
      return resolveEntityAreaId(e, deviceArea) === areaId;
    })
    .map((e) => e.entity_id);
}

export async function devicesInArea(areaId: string): Promise<DeviceRow[]> {
  const reg = await fetchRegistry();
  return reg.devices.filter((d) => d.area_id === areaId);
}

export async function lightsInArea(areaId: string): Promise<string[]> {
  return entitiesInArea(areaId, 'light');
}

export async function mediaPlayersInArea(areaId: string): Promise<string[]> {
  return entitiesInArea(areaId, 'media_player');
}

export async function areaIdsForScope(input: {
  areaIds?: string[];
  floorIds?: string[];
}): Promise<string[]> {
  const reg = await fetchRegistry();
  const set = new Set<string>();
  for (const id of input.areaIds || []) set.add(id);
  if (input.floorIds?.length) {
    const floors = await listFloors();
    for (const fid of input.floorIds) {
      const hit = floors.find((f) => f.id === fid);
      for (const aid of hit?.areaIds || []) set.add(aid);
      if (!hit) {
        for (const a of reg.areas.filter((row) => row.floor_id === fid)) set.add(a.area_id);
      }
    }
  }
  return [...set];
}

export async function resolveScopeTargets(areaIds: string[]): Promise<{
  areas: Array<{ id: string; name: string }>;
  lights: string[];
  mediaPlayers: string[];
}> {
  const reg = await fetchRegistry();
  const areas = areaIds.map((id) => {
    const row = reg.areas.find((a) => a.area_id === id);
    return { id, name: row?.name || id };
  });
  const lights: string[] = [];
  const mediaPlayers: string[] = [];
  for (const id of areaIds) {
    lights.push(...(await lightsInArea(id)));
    mediaPlayers.push(...(await mediaPlayersInArea(id)));
  }
  return {
    areas,
    lights: [...new Set(lights)],
    mediaPlayers: [...new Set(mediaPlayers)],
  };
}
