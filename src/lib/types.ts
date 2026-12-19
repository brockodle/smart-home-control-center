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

export type ServicesConfig = {
  modules?: ModuleFlags;
  urls: {
    homeAssistant: string;
    jellyfin: string;
    audiobookshelf?: string;
    audibleSync?: string;
    immich: string;
    cinema: string;
    cinemaReceiver: string;
    deco: string;
  };
  jellyfin?: {
    preferredDeviceName?: string;
  };
  preferredTv?: string;
  roku?: {
    enabled?: boolean;
    devices?: Array<{
      id: string;
      name: string;
      host: string;
      port: number;
      enabled?: boolean;
      haEntityIds?: string[];
    }>;
  };
  androidTv?: {
    enabled?: boolean;
    preferredProviderIds?: string[];
    devices?: Array<{
      id: string;
      name: string;
      host: string;
      port: number;
      enabled?: boolean;
    }>;
  };
  homeAssistant: {
    castTargetEntityId?: string;
    lights: string[];
    scenes: string[];
    switches: string[];
    mediaPlayers?: string[];
    remotes?: string[];
    cameras?: string[];
    floors?: Record<string, { label: string; areaIds: string[] }>;
  };
  /** Direct LAN MJPEG cams (µStreamer etc.). Client only receives id + name; URLs stay server-side. */
  lanCameras?: Array<{
    id: string;
    name: string;
  }>;
  quickActions: Array<{
    id: string;
    label: string;
    type: 'ha_scene' | 'ha_toggle' | 'deco_reboot' | 'link' | 'relax_wizard';
    entityId?: string;
    url?: string;
    /** Home hub card key to nest this action under (no top-row chrome). */
    parent?: string;
  }>;
  immich?: {
    defaultAlbumId?: string;
    slideshowIntervalMs?: number;
  };
  /** Public voice-assistant flags only (HA device ids never included). */
  voiceAssistants?: {
    default?: 'alexa' | 'google';
    alexa?: { enabled?: boolean };
    google?: { enabled?: boolean };
  };
  homelab?: {
    managedServices?: Array<{
      id: string;
      label: string;
      container: string;
      restart: string;
    }>;
  };
  automations?: {
    theaterMode?: {
      enabled?: boolean;
      brightnessPct?: number;
      nightOnly?: boolean;
      areaLights?: Record<string, string[]>;
    };
    ambientLighting?: {
      enabled?: boolean;
      themedBrightnessPct?: number;
      relaxBrightnessPct?: number;
      zones?: Array<{
        id: string;
        label: string;
        areaId?: string;
        mediaPlayerEntityIds?: string[];
        colorLightEntityIds?: string[];
      }>;
    };
  };
};

export type RelaxActivityId =
  | 'satisfying'
  | 'cleaning'
  | 'audiobook'
  | 'cozy_cabin'
  | 'nature'
  | 'hdr_demo';
