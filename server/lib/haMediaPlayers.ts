import fs from 'node:fs';
import { CONFIG_PATH, config } from '../config.js';
import { upstreamJson } from './http.js';
import { haAuthHeaders } from './haAuth.js';
import {
  categorizeMediaPlayer,
  mediaPlayerCategoryTier,
  mediaPlayerInNowPlayingPool,
} from './mediaPlayerSpeakers.js';

export type HaPlayerState = {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
};

export function haAttrText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v != null && v !== '' ? String(v).trim() : '';
}

/** Audible sync allows 0; Up Next sync requires > 0 and floors. */
export function haAttrNum(
  v: unknown,
  opts?: { allowZero?: boolean; floor?: boolean }
): number | null {
  const allowZero = opts?.allowZero ?? false;
  const ok = (n: number) => Number.isFinite(n) && (allowZero ? n >= 0 : n > 0);
  if (typeof v === 'number' && ok(v)) return opts?.floor ? Math.floor(v) : v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (ok(n)) return opts?.floor ? Math.floor(n) : n;
  }
  return null;
}

export function readHaMediaAllowlist(): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as {
      homeAssistant?: { mediaPlayers?: string[] };
    };
    const list = raw.homeAssistant?.mediaPlayers || [];
    return list.map(String).filter(Boolean);
  } catch {
    return [];
  }
}

export function haPlaybackStateRank(state: string): number {
  if (state === 'playing') return 3;
  if (state === 'paused') return 2;
  if (state === 'on') return 1;
  return 0;
}

export function haPlayerDeviceTier(
  entityId: string,
  nameHint: string,
  deviceClass?: string | null,
  mode: 'audible' | 'up-next' = 'up-next'
): number {
  const id = entityId.toLowerCase();
  if (mode === 'up-next') {
    if (id.startsWith('home_cinema:')) return -1;
    if (id.startsWith('jellyfin:')) return 0;
    if (
      id.includes('game_room_rivendell') ||
      id.includes('game_room_tv') ||
      id.startsWith('media_player.game_room_tv_')
    ) {
      return 0;
    }
    if (id.includes('game_room_rock_u')) return 2;
    return mediaPlayerCategoryTier(categorizeMediaPlayer(entityId, nameHint, deviceClass));
  }
  if (
    id.includes('game_room_rivendell') ||
    id.includes('game_room_tv') ||
    id.startsWith('media_player.game_room_tv_')
  ) {
    return 0;
  }
  return mediaPlayerCategoryTier(categorizeMediaPlayer(entityId, nameHint, deviceClass));
}

export function pickHaNowPlaying(
  states: HaPlayerState[],
  allowlist: string[],
  isCandidate: (st: HaPlayerState) => boolean,
  mode: 'audible' | 'up-next' = 'up-next'
): HaPlayerState | null {
  const candidates = states.filter((s) => {
    if (!isCandidate(s)) return false;
    const deviceClass =
      typeof s.attributes?.device_class === 'string' ? s.attributes.device_class : null;
    return mediaPlayerInNowPlayingPool(
      s.entity_id,
      allowlist.length ? allowlist : null,
      haAttrText(s.attributes?.friendly_name),
      deviceClass
    );
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const aClass =
      typeof a.attributes?.device_class === 'string' ? a.attributes.device_class : null;
    const bClass =
      typeof b.attributes?.device_class === 'string' ? b.attributes.device_class : null;
    const tier =
      haPlayerDeviceTier(a.entity_id, haAttrText(a.attributes?.friendly_name), aClass, mode) -
      haPlayerDeviceTier(b.entity_id, haAttrText(b.attributes?.friendly_name), bClass, mode);
    if (tier !== 0) return tier;
    return haPlaybackStateRank(b.state) - haPlaybackStateRank(a.state);
  });
  return candidates[0] || null;
}

export async function fetchHaPlayerStates(
  enrich?: (states: HaPlayerState[]) => Promise<void>
): Promise<HaPlayerState[]> {
  if (!config.ha.token) return [];
  const r = await upstreamJson(`${config.ha.url}/api/states`, {
    headers: haAuthHeaders(),
  });
  if (!r.ok || !Array.isArray(r.data)) return [];
  const states = r.data as HaPlayerState[];
  if (enrich) await enrich(states);
  return states;
}
