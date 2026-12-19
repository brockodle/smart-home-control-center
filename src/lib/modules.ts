import { api } from './api';
import type { ModuleFlags, ServicesConfig } from './types';

export const emptyModules: ModuleFlags = {
  homeAssistant: false,
  jellyfin: false,
  audiobookshelf: false,
  immich: false,
  cinema: false,
  deco: false,
  roku: false,
  androidTv: false,
  igdb: false,
};

export async function loadModules(): Promise<ModuleFlags> {
  const cfg = await api<ServicesConfig>('/api/health/config');
  return { ...emptyModules, ...(cfg.modules || {}) };
}

export function mediaHomePath(modules: ModuleFlags): string {
  if (modules.jellyfin) return '/media/jellyfin';
  if (modules.audiobookshelf) return '/media/audiobooks';
  return '/media/up-next/tv';
}
