export type HaAttrs = {
  friendly_name?: string;
  brightness?: number;
  supported_features?: number;
  current_temperature?: number;
  temperature?: number;
  hvac_modes?: string[];
  hvac_mode?: string;
  current_position?: number;
  volume_level?: number;
  is_volume_muted?: boolean;
  media_title?: string;
  media_artist?: string;
  media_album_name?: string;
  media_series_title?: string;
  media_season?: number;
  media_episode?: number;
  media_episode_title?: string;
  media_duration?: number;
  media_position?: number;
  media_position_updated_at?: string;
  media_content_type?: string;
  app_name?: string;
  source?: string;
  source_list?: string[];
  entity_picture?: string;
  brand?: string;
  model_name?: string;
  unit_of_measurement?: string;
  device_class?: string;
  event_type?: string;
  min?: number;
  max?: number;
  step?: number;
  hc_last_title?: string;
  hc_ending?: boolean;
  hc_remaining_sec?: number;
  hc_overview?: string;
  hc_episode_overview?: string;
};

export type HaEntity = {
  entity_id: string;
  state: string;
  name: string;
  domain: string;
  unavailable?: boolean;
  attributes?: HaAttrs;
  last_changed?: string;
  last_updated?: string;
};

/** HA WebRTC cam or proxied LAN MJPEG (µStreamer). */
export type CameraItem = HaEntity & {
  kind?: 'ha' | 'mjpeg';
  lanId?: string;
};

export function isUnavailable(e: HaEntity): boolean {
  return Boolean(e.unavailable) || e.state === 'unavailable' || e.state === 'unknown';
}

export const DOMAIN_GROUPS: Array<{ key: string; label: string; domains: string[] }> = [
  { key: 'media', label: 'Media', domains: ['media_player'] },
  { key: 'lights', label: 'Lights', domains: ['light'] },
  { key: 'switches', label: 'Switches', domains: ['switch', 'input_boolean'] },
  { key: 'climate', label: 'Climate', domains: ['climate', 'fan', 'humidifier', 'water_heater'] },
  { key: 'covers', label: 'Covers', domains: ['cover', 'valve'] },
  { key: 'locks', label: 'Locks', domains: ['lock'] },
  { key: 'scenes', label: 'Scenes', domains: ['scene'] },
  { key: 'remotes', label: 'Remotes', domains: ['remote'] },
  { key: 'other', label: 'Other', domains: ['vacuum', 'lawn_mower', 'siren'] },
];
