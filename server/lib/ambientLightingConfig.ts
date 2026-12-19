import { readServicesFile } from './servicesConfig.js';

export type AmbientLightingZone = {
  id: string;
  label: string;
  areaId?: string;
  mediaPlayerEntityIds: string[];
  colorLightEntityIds: string[];
};

export type AmbientLightingConfig = {
  enabled: boolean;
  themedBrightnessPct: number;
  relaxBrightnessPct: number;
  zones: AmbientLightingZone[];
};

const DEFAULT_GAME_ROOM_PLAYERS = [
  'media_player.game_room_rivendell',
  'media_player.game_room_rock_u',
  'media_player.game_room_tv',
];

export function readAmbientLightingConfig(): AmbientLightingConfig {
  const raw = readServicesFile().automations?.ambientLighting as
    | Partial<AmbientLightingConfig>
    | undefined;
  const zones = Array.isArray(raw?.zones) ? raw.zones : [];
  const normalizedZones: AmbientLightingZone[] = zones.length
    ? zones.map((z) => ({
        id: String(z.id || 'zone'),
        label: String(z.label || z.id || 'Zone'),
        areaId: typeof z.areaId === 'string' ? z.areaId : undefined,
        mediaPlayerEntityIds: Array.isArray(z.mediaPlayerEntityIds)
          ? z.mediaPlayerEntityIds.map(String)
          : [],
        colorLightEntityIds: Array.isArray(z.colorLightEntityIds)
          ? z.colorLightEntityIds.map(String)
          : [],
      }))
    : [
        {
          id: 'game_room',
          label: 'Game Room',
          mediaPlayerEntityIds: DEFAULT_GAME_ROOM_PLAYERS,
          colorLightEntityIds: [],
        },
      ];

  return {
    enabled: raw?.enabled !== false,
    themedBrightnessPct: Number(raw?.themedBrightnessPct ?? 25) || 25,
    relaxBrightnessPct: Number(raw?.relaxBrightnessPct ?? 25) || 25,
    zones: normalizedZones,
  };
}

export function zoneForMediaPlayer(entityId: string): AmbientLightingZone | null {
  const cfg = readAmbientLightingConfig();
  if (!cfg.enabled) return null;
  return cfg.zones.find((z) => z.mediaPlayerEntityIds.includes(entityId)) || null;
}

export function allConfiguredColorLights(): string[] {
  const cfg = readAmbientLightingConfig();
  const ids = new Set<string>();
  for (const zone of cfg.zones) {
    for (const id of zone.colorLightEntityIds) ids.add(id);
  }
  return [...ids];
}
