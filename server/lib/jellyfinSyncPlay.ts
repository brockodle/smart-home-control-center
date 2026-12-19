/**
 * One-shot Jellyfin Sync Play: launch+align or align-only across Sessions.
 *
 * Sequence (strict):
 * 1) Read live playheads (ECP for Rock U)
 * 2) Pause every device and wait until pause is confirmed
 * 3) Seek devices that can seek (never ECP-relaunch Rock U — that restarts
 *    from the bookmark and often kills audio via DirectPlay)
 * 4) Unpause everyone at once
 *
 * Rock U transport = HA `media_player.game_room_rock_u` (Roku integration / ECP).
 * Crystal transport = Jellyfin HA media_player (discovered) + Session commands.
 * Do not use Android-TV cast entities for Crystal — they have no seek bit.
 */
import { config } from '../config.js';
import { getLaunchCoordinator } from '../android-tv/androidTvLaunchCoordinator.js';
import { haHeaders } from './haAuth.js';
import { jellyfinHeaders } from './jellyfinItems.js';
import { upstreamJson } from './http.js';
import {
  getPreferredRokuDevice,
  getRokuDeviceById,
  haEntitiesForRokuDevice,
  readServicesRoku,
} from '../roku/rokuDeviceRegistry.js';
import { createRokuEcpClient } from '../roku/rokuEcpClient.js';
import { getRokuLaunchCoordinator } from '../roku/rokuLaunchCoordinator.js';
import type { RokuDeviceConfig } from '../roku/rokuTypes.js';

const TICKS_PER_SEC = 10_000_000;
const WAIT_MS = 25_000;
const PAUSE_WAIT_MS = 15_000;
const SEEK_VERIFY_MS = 8_000;
const POLL_MS = 700;
/** Treat positions within this many ticks as "near zero" for cold start. */
const NEAR_ZERO_TICKS = 5 * TICKS_PER_SEC;
const SEEK_TOLERANCE_SEC = 15;
const HA_SEEK_FEATURE = 2;

export type SyncPlayMode = 'launch_and_align' | 'align_only';

export type SyncPlayTargetIn = {
  sessionId?: string;
  label?: string;
  rokuDeviceId?: string;
  androidTvDeviceId?: string;
};

export type SyncPlayRequest = {
  itemId?: string;
  mode: SyncPlayMode;
  targets?: SyncPlayTargetIn[];
  /** When true (default for align_only), find sessions playing the same item if picks are incomplete. */
  autoDetect?: boolean;
  /**
   * Optional playhead from Now Playing (seconds). When set, used as the seek target
   * after pause (takes priority over live session max when greater).
   */
  targetPositionSec?: number;
};

export type SyncPlayParticipant = {
  sessionId: string;
  deviceName: string;
  itemId: string | null;
  positionTicks: number;
  wasPaused: boolean;
};

export type SyncPlayResult = {
  ok: true;
  mode: SyncPlayMode;
  targetTicks: number;
  participants: SyncPlayParticipant[];
  message: string;
};

export class SyncPlayError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type JfNowPlaying = {
  Id?: string;
  Name?: string;
  SeriesName?: string;
  Type?: string;
  UserData?: { PlaybackPositionTicks?: number };
};

type JfSession = {
  Id?: string;
  DeviceName?: string;
  Client?: string;
  UserId?: string;
  SupportsRemoteControl?: boolean;
  SupportsMediaControl?: boolean;
  NowPlayingItem?: JfNowPlaying;
  PlayState?: { IsPaused?: boolean; PositionTicks?: number; CanSeek?: boolean };
};

/** Session can receive Playstate over the Jellyfin WebSocket. */
export function jellyfinSessionRemoteLive(session: {
  SupportsRemoteControl?: boolean;
  SupportsMediaControl?: boolean;
} | null | undefined): boolean {
  if (!session) return false;
  // Top-level flags are what the dashboard uses; both false ⇒ commands are no-ops.
  return session.SupportsRemoteControl === true || session.SupportsMediaControl === true;
}

function headers() {
  return jellyfinHeaders();
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export function ticksToSeconds(ticks: number): number {
  return ticks / TICKS_PER_SEC;
}

export function secondsToTicks(sec: number): number {
  return Math.round(sec * TICKS_PER_SEC);
}

/** Furthest-ahead playhead; if all near zero, return 0. */
export function computeAlignTargetTicks(positions: number[]): number {
  if (!positions.length) return 0;
  const max = Math.max(...positions);
  if (positions.every((p) => p <= NEAR_ZERO_TICKS)) return 0;
  return max;
}

/**
 * Align target when Rock U can't seek safely: use Rock U's playhead so Crystal
 * (etc.) seek to the stick instead of ECP-relaunching Jellyfin (which drops audio).
 */
export function computeSafeAlignTargetTicks(
  sessions: JfSession[],
  positionTicks: number[]
): number {
  if (!sessions.length || sessions.length !== positionTicks.length) {
    return computeAlignTargetTicks(positionTicks);
  }
  const rokuPositions: number[] = [];
  for (let i = 0; i < sessions.length; i++) {
    if (sessionNeedsRokuResumeSeek(sessions[i])) rokuPositions.push(positionTicks[i]);
  }
  if (!rokuPositions.length) return computeAlignTargetTicks(positionTicks);
  return computeAlignTargetTicks(rokuPositions);
}

/** Same physical box under different Jellyfin/TV names (Streaming Stick 4K ≡ Rock U). */
export function jellyfinSyncDeviceFamily(nameOrId: string | null | undefined): string {
  const label = String(nameOrId || '').toLowerCase().trim();
  if (label === 'rock-u') return 'rock-u';
  const raw = label.replace(/[^a-z0-9]+/g, '');
  if (!raw) return 'unknown';
  if (raw.includes('rocku') || raw.includes('streamingstick')) return 'rock-u';
  if (raw.includes('powercrystal')) return 'power-crystal';
  if (raw.includes('rivendell') || raw.includes('gameroomtv')) return 'rivendell';
  return raw;
}

/** One session per physical device; prefer furthest Now Playing playhead. */
export function dedupeSessionsByDeviceFamily(sessions: JfSession[]): JfSession[] {
  const best = new Map<string, JfSession>();
  for (const s of sessions) {
    if (!s.Id) continue;
    const family = jellyfinSyncDeviceFamily(s.DeviceName || s.Client || s.Id);
    const prev = best.get(family);
    if (!prev) {
      best.set(family, s);
      continue;
    }
    const prevTicks = Number(prev.PlayState?.PositionTicks) || 0;
    const nextTicks = Number(s.PlayState?.PositionTicks) || 0;
    if (nextTicks > prevTicks) best.set(family, s);
  }
  return [...best.values()];
}

export async function fetchJellyfinSessions(): Promise<JfSession[]> {
  const r = await upstreamJson(`${config.jellyfin.url}/Sessions`, {
    headers: headers(),
  });
  if (!r.ok || !Array.isArray(r.data)) return [];
  return r.data as JfSession[];
}

async function playNow(sessionId: string, itemId: string): Promise<void> {
  const params = new URLSearchParams({
    playCommand: 'PlayNow',
    itemIds: itemId,
  });
  const r = await upstreamJson(
    `${config.jellyfin.url}/Sessions/${encodeURIComponent(sessionId)}/Playing?${params}`,
    { method: 'POST', headers: headers() }
  );
  if (!r.ok && r.status !== 204) {
    throw new SyncPlayError(
      502,
      'play_now_failed',
      `PlayNow failed on session ${sessionId}: ${r.error || r.text || r.status}`
    );
  }
}

export function mediaTypeForRokuDeepLink(itemType: string | null | undefined): string {
  const t = String(itemType || '').toLowerCase();
  if (t === 'episode') return 'episode';
  if (t === 'series' || t === 'season') return 'series';
  return 'movie';
}

/**
 * Rock U / Streaming Stick: never Session-Seek or HA media_seek.
 * Even when Jellyfin reports CanSeek/SupportsRemoteControl, seek restarts
 * DirectPlay from 0 and often kills audio — always align others TO the stick.
 */
export function sessionNeedsRokuResumeSeek(session: JfSession): boolean {
  return jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '') === 'rock-u';
}

export function isRockUSession(session: JfSession): boolean {
  return sessionNeedsRokuResumeSeek(session);
}

function resolveRockUDevice(): RokuDeviceConfig | null {
  try {
    return getRokuDeviceById('rock-u');
  } catch {
    return getPreferredRokuDevice();
  }
}

/** Live Rock U playhead from ECP (JF /Sessions often lags or resets after deep link). */
async function readRockUEcpPositionTicks(): Promise<number | null> {
  const device = resolveRockUDevice();
  if (!device) return null;
  try {
    const player = await createRokuEcpClient().mediaPlayer(device);
    if (typeof player.positionMs === 'number' && player.positionMs >= 0) {
      return secondsToTicks(player.positionMs / 1000);
    }
  } catch {
    /* ECP unreachable */
  }
  return null;
}

async function playingCommand(
  sessionId: string,
  command: 'Pause' | 'Unpause' | 'Seek',
  seekTicks?: number
): Promise<void> {
  const params = new URLSearchParams();
  if (command === 'Seek') {
    params.set('SeekPositionTicks', String(Math.round(seekTicks ?? 0)));
  }
  const qs = params.toString();
  const r = await upstreamJson(
    `${config.jellyfin.url}/Sessions/${encodeURIComponent(sessionId)}/Playing/${command}${qs ? `?${qs}` : ''}`,
    { method: 'POST', headers: headers() }
  );
  if (!r.ok && r.status !== 204) {
    throw new SyncPlayError(
      502,
      'session_command_failed',
      `${command} failed on session ${sessionId}: ${r.error || r.text || r.status}`
    );
  }
}

function sessionLabel(s: JfSession): string {
  return (s.DeviceName || s.Client || 'Jellyfin').trim() || 'Jellyfin';
}

function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function sessionMatchesLabel(session: JfSession, label: string): boolean {
  const a = normalizeName(sessionLabel(session));
  const b = normalizeName(label);
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

function findSessionById(sessions: JfSession[], id: string): JfSession | null {
  return sessions.find((s) => s.Id === id) || null;
}

/** Sessions currently playing a given Jellyfin item id. */
export function sessionsPlayingItem(sessions: JfSession[], itemId: string): JfSession[] {
  const want = String(itemId || '').trim();
  if (!want) return [];
  return sessions.filter((s) => s.Id && s.NowPlayingItem?.Id === want);
}

/**
 * Resolve align_only participants:
 * - If targets with sessionIds provided, verify they share the same NowPlaying item
 *   (or match optional itemId).
 * - If fewer than 2 valid picks, auto-detect sessions playing the same item
 *   (prefer itemId when provided; else the most common NowPlaying item among active sessions).
 */
export function resolveAlignSessions(
  sessions: JfSession[],
  opts: { itemId?: string; targets?: SyncPlayTargetIn[]; autoDetect?: boolean }
): { itemId: string; sessions: JfSession[] } {
  const autoDetect = opts.autoDetect !== false;
  const picked: JfSession[] = [];
  for (const t of opts.targets || []) {
    if (t.sessionId) {
      const s = findSessionById(sessions, t.sessionId);
      if (s) picked.push(s);
      continue;
    }
    if (t.label) {
      const s = sessions.find((x) => sessionMatchesLabel(x, t.label!));
      if (s) picked.push(s);
    }
  }

  const uniquePicked = dedupeSessionsByDeviceFamily(
    [...new Map(picked.filter((s) => s.Id).map((s) => [s.Id!, s])).values()]
  );

  if (uniquePicked.length >= 2) {
    const ids = uniquePicked.map((s) => s.NowPlayingItem?.Id).filter(Boolean) as string[];
    if (ids.length < uniquePicked.length) {
      throw new SyncPlayError(
        409,
        'not_playing',
        `Selected devices are not all playing: ${uniquePicked
          .filter((s) => !s.NowPlayingItem?.Id)
          .map(sessionLabel)
          .join(', ')}`
      );
    }
    const first = ids[0];
    if (!ids.every((id) => id === first)) {
      throw new SyncPlayError(
        409,
        'item_mismatch',
        'Selected devices are not playing the same Jellyfin item'
      );
    }
    if (opts.itemId && opts.itemId !== first) {
      throw new SyncPlayError(
        409,
        'item_mismatch',
        'Selected devices are playing a different item than the one chosen'
      );
    }
    return { itemId: first, sessions: uniquePicked };
  }

  if (!autoDetect) {
    throw new SyncPlayError(
      400,
      'need_two_sessions',
      'Pick at least two Jellyfin sessions that are playing, or enable auto-detect'
    );
  }

  let itemId = opts.itemId?.trim() || '';
  if (!itemId) {
    const counts = new Map<string, number>();
    for (const s of sessions) {
      const id = s.NowPlayingItem?.Id;
      if (!id) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    let best: string | null = null;
    let bestN = 0;
    for (const [id, n] of counts) {
      if (n > bestN) {
        best = id;
        bestN = n;
      }
    }
    if (!best || bestN < 2) {
      throw new SyncPlayError(
        409,
        'no_shared_playback',
        'Could not find two Jellyfin devices playing the same video'
      );
    }
    itemId = best;
  }

  const matched = dedupeSessionsByDeviceFamily(sessionsPlayingItem(sessions, itemId));
  if (matched.length < 2) {
    throw new SyncPlayError(
      409,
      'no_shared_playback',
      itemId
        ? 'Fewer than two Jellyfin devices are playing that item'
        : 'Could not find two Jellyfin devices playing the same video'
    );
  }
  return { itemId, sessions: matched };
}

async function waitForSessionPlayingItem(
  wantSessionIds: string[],
  itemId: string,
  labels: string[]
): Promise<JfSession[]> {
  const deadline = Date.now() + WAIT_MS;
  const remaining = new Set(wantSessionIds);
  let last: JfSession[] = [];
  while (Date.now() < deadline) {
    const all = await fetchJellyfinSessions();
    last = [];
    for (const id of wantSessionIds) {
      const s = findSessionById(all, id);
      if (s?.NowPlayingItem?.Id === itemId) {
        last.push(s);
        remaining.delete(id);
      }
    }
    if (remaining.size === 0) return last;
    await sleep(POLL_MS);
  }
  const waiting = [...remaining].map((id, i) => labels[i] || id);
  throw new SyncPlayError(
    504,
    'playback_timeout',
    `Timed out waiting for playback on: ${waiting.join(', ')}`
  );
}

async function ensureSessionForTarget(
  target: SyncPlayTargetIn,
  itemId: string,
  itemTitle: string
): Promise<{ sessionId: string; label: string }> {
  const sessions = await fetchJellyfinSessions();
  if (target.sessionId) {
    const s = findSessionById(sessions, target.sessionId);
    if (s?.Id) return { sessionId: s.Id, label: target.label || sessionLabel(s) };
  }
  if (target.label) {
    const s = sessions.find((x) => sessionMatchesLabel(x, target.label!));
    if (s?.Id) return { sessionId: s.Id, label: target.label };
  }

  // Cold launch via Roku / Android TV, then wait for a matching session.
  // Prefer an existing session on this item — ECP deep-link relaunch restarts
  // playback (often from 0) and frequently drops Rock U audio.
  if (target.rokuDeviceId) {
    const existing = (await fetchJellyfinSessions()).find(
      (s) =>
        s.Id &&
        jellyfinSyncDeviceFamily(s.DeviceName || s.Client || '') === 'rock-u' &&
        (!itemId || s.NowPlayingItem?.Id === itemId || !s.NowPlayingItem)
    );
    if (existing?.Id && existing.NowPlayingItem?.Id === itemId) {
      return { sessionId: existing.Id, label: target.label || sessionLabel(existing) };
    }
    if (existing?.Id && existing.NowPlayingItem?.Id) {
      throw new SyncPlayError(
        409,
        'roku_busy',
        `Rock U is already playing something else — stop it or sync with the current title`
      );
    }
    const roku = getRokuLaunchCoordinator();
    const launched = await roku.launch(target.rokuDeviceId, {
      mediaId: itemId,
      mediaType: 'movie',
      provider: 'jellyfin',
      title: itemTitle,
      jellyfinId: itemId,
    });
    if (!launched.success) {
      throw new SyncPlayError(
        502,
        'launch_failed',
        launched.message || `Failed to launch Jellyfin on ${target.label || 'Roku'}`
      );
    }
  } else if (target.androidTvDeviceId) {
    const atv = getLaunchCoordinator();
    const launched = await atv.launch(target.androidTvDeviceId, {
      mediaId: itemId,
      mediaType: 'movie',
      provider: 'jellyfin',
      title: itemTitle,
      jellyfinId: itemId,
    });
    if (!launched.success) {
      throw new SyncPlayError(
        502,
        'launch_failed',
        launched.message || `Failed to launch Jellyfin on ${target.label || 'Android TV'}`
      );
    }
  } else {
    throw new SyncPlayError(
      400,
      'unresolved_target',
      `No Jellyfin session for “${target.label || 'device'}” — open Jellyfin on that device first`
    );
  }

  const label = target.label || target.rokuDeviceId || target.androidTvDeviceId || 'device';
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const all = await fetchJellyfinSessions();
    const match =
      (target.label && all.find((s) => sessionMatchesLabel(s, target.label!))) ||
      all.find((s) => s.NowPlayingItem?.Id === itemId && sessionMatchesLabel(s, label));
    if (match?.Id) return { sessionId: match.Id, label: sessionLabel(match) };
    // Also accept any new session on the expected device name patterns.
    const fuzzy = all.find(
      (s) =>
        s.Id &&
        s.NowPlayingItem?.Id === itemId &&
        (/rock.?u|power.?crystal|rivendell/i.test(sessionLabel(s)) ||
          sessionMatchesLabel(s, label))
    );
    if (fuzzy?.Id) return { sessionId: fuzzy.Id, label: sessionLabel(fuzzy) };
    await sleep(POLL_MS);
  }
  throw new SyncPlayError(
    504,
    'session_timeout',
    `Timed out waiting for Jellyfin session on “${label}”`
  );
}

function toParticipant(s: JfSession): SyncPlayParticipant {
  return {
    sessionId: s.Id!,
    deviceName: sessionLabel(s),
    itemId: s.NowPlayingItem?.Id || null,
    positionTicks: Number(s.PlayState?.PositionTicks) || 0,
    wasPaused: Boolean(s.PlayState?.IsPaused),
  };
}

/** True when every wanted session is still on itemId and reports paused. */
export function sessionsAllPaused(
  sessions: JfSession[],
  wantIds: string[],
  itemId: string
): { ok: boolean; paused: JfSession[]; missing: string[] } {
  const paused: JfSession[] = [];
  const missing: string[] = [];
  for (const id of wantIds) {
    const s = findSessionById(sessions, id);
    if (!s?.Id || s.NowPlayingItem?.Id !== itemId) {
      missing.push(id);
      continue;
    }
    if (!s.PlayState?.IsPaused) {
      missing.push(id);
      continue;
    }
    paused.push(s);
  }
  return { ok: missing.length === 0 && paused.length === wantIds.length, paused, missing };
}

type HaPlayerState = {
  entity_id: string;
  state: string;
  attributes?: {
    media_title?: string;
    media_position?: number;
    media_content_id?: string;
    friendly_name?: string;
    supported_features?: number;
    app_name?: string;
  };
};

/** Static fallbacks — prefer discoverHaEntitiesForSession at runtime. */
export function haEntitiesForSession(session: JfSession): string[] {
  const family = jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '');
  if (family === 'rock-u') {
    const fromConfig = haEntitiesForRokuDevice('rock-u');
    if (fromConfig.length) return fromConfig;
    const roku = readServicesRoku().devices.find(
      (d) => d.id === 'rock-u' || /rock.?u/i.test(d.name)
    );
    return roku?.haEntityIds?.length
      ? [...roku.haEntityIds]
      : ['media_player.game_room_rock_u'];
  }
  if (family === 'power-crystal') {
    // Cast Android-TV entities (power_crystal / _2) have no seek — Jellyfin integration
    // entities are discovered live (e.g. media_player.power_crystal_7).
    return ['media_player.living_room_power_crystal'];
  }
  if (family === 'rivendell') {
    return ['media_player.game_room_rivendell', 'media_player.game_room_tv'];
  }
  return [];
}

async function fetchHaMediaPlayers(): Promise<HaPlayerState[]> {
  if (!config.ha?.url || !config.ha?.token) return [];
  const r = await upstreamJson(`${config.ha.url}/api/states`, {
    headers: haHeaders(),
  });
  if (!r.ok || !Array.isArray(r.data)) return [];
  return (r.data as HaPlayerState[]).filter((e) =>
    String(e.entity_id || '').startsWith('media_player.')
  );
}

/**
 * Resolve the HA media_player(s) that can actually pause/seek this session.
 * Rock U → Roku entity. Crystal → Jellyfin HA player matching title/item id.
 */
export async function discoverHaEntitiesForSession(
  session: JfSession,
  haPlayers?: HaPlayerState[]
): Promise<string[]> {
  const family = jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '');
  if (family === 'rock-u') return haEntitiesForSession(session);

  const players = haPlayers || (await fetchHaMediaPlayers());
  const itemId = session.NowPlayingItem?.Id || '';
  const title = (session.NowPlayingItem?.Name || '').toLowerCase().trim();
  const deviceHint = normalizeName(session.DeviceName || session.Client || '');

  const scored: Array<{ id: string; score: number }> = [];
  for (const p of players) {
    const id = p.entity_id;
    const attrs = p.attributes || {};
    const features = Number(attrs.supported_features) || 0;
    const canSeek = Boolean(features & HA_SEEK_FEATURE);
    const state = String(p.state || '');
    if (state === 'unavailable' || state === 'unknown') continue;

    let score = 0;
    const contentId = String(attrs.media_content_id || '');
    const mediaTitle = String(attrs.media_title || '').toLowerCase();
    const fname = String(attrs.friendly_name || '').toLowerCase();
    const idNorm = normalizeName(id);

    if (itemId && contentId.includes(itemId)) score += 50;
    if (title && mediaTitle && (mediaTitle.includes(title) || title.includes(mediaTitle))) {
      score += 30;
    }
    if (deviceHint && (idNorm.includes(deviceHint) || normalizeName(fname).includes(deviceHint))) {
      score += 20;
    }
    if (family === 'power-crystal' && idNorm.includes('powercrystal')) score += 10;
    if (canSeek) score += 15;
    if (state === 'playing' || state === 'paused') score += 10;
    // Prefer Jellyfin integration entities over bare Android TV cast players.
    if (/power_crystal_\d+$/.test(id) || id.includes('jellyfin')) score += 8;
    if (id === 'media_player.power_crystal' || id === 'media_player.power_crystal_2') {
      score -= 40;
    }

    if (score > 0) scored.push({ id, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored.filter((s) => s.score >= 25).map((s) => s.id);
  if (best.length) return [...new Set(best.slice(0, 3))];
  return haEntitiesForSession(session);
}

async function haMediaService(
  service: 'media_pause' | 'media_play' | 'media_seek' | 'media_stop' | 'media_next_track' | 'media_previous_track',
  entityId: string,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  if (!config.ha?.url || !config.ha?.token) return false;
  const r = await upstreamJson(`${config.ha.url}/api/services/media_player/${service}`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({ entity_id: entityId, ...extra }),
  });
  return Boolean(r.ok || r.status === 200 || r.status === 201);
}

/**
 * When Jellyfin Session Playstate is ignored (SupportsRemoteControl=false), drive the
 * matching HA media_player instead (Jellyfin integration for Crystal, Roku for Rock U).
 */
export async function dispatchJellyfinPlaystateViaHa(
  sessionId: string,
  command: string,
  seekTicks?: number
): Promise<{ ok: boolean; entities: string[] }> {
  const sessions = await fetchJellyfinSessions();
  const session = sessions.find((s) => s.Id === sessionId);
  if (!session?.Id) return { ok: false, entities: [] };

  const entities = await discoverHaEntitiesForSession(session);
  if (!entities.length) return { ok: false, entities: [] };

  const cmd = String(command || '');
  let any = false;

  if (cmd === 'PlayPause') {
    let paused = Boolean(session.PlayState?.IsPaused);
    for (const id of entities) {
      const st = await haEntityState(id);
      if (st && (st.state === 'paused' || st.state === 'playing')) {
        paused = st.state === 'paused';
        break;
      }
    }
    const service = paused ? 'media_play' : 'media_pause';
    for (const id of entities) {
      if (await haMediaService(service, id)) any = true;
    }
    return { ok: any, entities };
  }

  const map: Record<string, 'media_pause' | 'media_play' | 'media_stop' | 'media_next_track' | 'media_previous_track'> = {
    Pause: 'media_pause',
    Unpause: 'media_play',
    Stop: 'media_stop',
    NextTrack: 'media_next_track',
    PreviousTrack: 'media_previous_track',
  };

  if (cmd === 'Seek') {
    // HA/Roku seek on Rock U restarts the stream from 0 — refuse.
    if (isRockUSession(session)) return { ok: false, entities };
    const sec = ticksToSeconds(Number(seekTicks) || 0);
    for (const id of entities) {
      if (/rock_u|roku/i.test(id)) continue;
      if (await haMediaService('media_seek', id, { seek_position: sec })) any = true;
    }
    return { ok: any, entities };
  }

  const service = map[cmd];
  if (!service) return { ok: false, entities };
  for (const id of entities) {
    if (await haMediaService(service, id)) any = true;
  }
  return { ok: any, entities };
}

async function haEntityState(entityId: string): Promise<HaPlayerState | null> {
  if (!config.ha?.url || !config.ha?.token) return null;
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as HaPlayerState;
}

async function readRockUEcpPlayer(): Promise<{
  state: string | null;
  positionMs: number | null;
  audio: string | null;
} | null> {
  const device = resolveRockUDevice();
  if (!device) return null;
  try {
    const player = await createRokuEcpClient().mediaPlayer(device);
    const audio = /audio="([^"]*)"/i.exec(player.raw || '')?.[1] || null;
    return {
      state: player.state,
      positionMs: player.positionMs,
      audio,
    };
  } catch {
    return null;
  }
}

function isPausedState(state: string | null | undefined): boolean {
  const s = String(state || '').toLowerCase();
  return s === 'pause' || s === 'paused';
}

function isPlayingState(state: string | null | undefined): boolean {
  const s = String(state || '').toLowerCase();
  return s === 'play' || s === 'playing' || s === 'buffer' || s === 'buffering';
}

/** Pause one session. Rock U: HA Roku only (JF Session Pause is a no-op / can glitch). */
async function pauseSession(session: JfSession, entityIds: string[]): Promise<void> {
  const family = jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '');
  if (family !== 'rock-u' && session.Id) {
    try {
      await playingCommand(session.Id, 'Pause');
    } catch {
      /* HA below */
    }
  }
  for (const entityId of entityIds) {
    await haMediaService('media_pause', entityId);
  }
}

async function unpauseSession(session: JfSession, entityIds: string[]): Promise<void> {
  const family = jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '');
  if (family !== 'rock-u' && session.Id) {
    try {
      await playingCommand(session.Id, 'Unpause');
    } catch {
      /* HA below */
    }
  }
  for (const entityId of entityIds) {
    await haMediaService('media_play', entityId);
  }
}

async function seekSessionToTicks(
  session: JfSession,
  ticks: number,
  entityIds: string[]
): Promise<void> {
  // Never seek Rock U (Session Seek / HA seek / ECP relaunch all restart from 0).
  if (isRockUSession(session)) return;

  const sec = ticksToSeconds(ticks);
  if (session.Id) {
    try {
      await playingCommand(session.Id, 'Seek', ticks);
    } catch {
      /* HA fallback */
    }
  }
  for (const entityId of entityIds) {
    // Belt-and-suspenders: never media_seek a Roku entity.
    if (/rock_u|roku/i.test(entityId)) continue;
    await haMediaService('media_seek', entityId, { seek_position: sec });
  }
}

async function sessionIsPausedConfirmed(
  session: JfSession,
  entityIds: string[]
): Promise<boolean> {
  const family = jellyfinSyncDeviceFamily(session.DeviceName || session.Client || '');
  if (family === 'rock-u') {
    const ecp = await readRockUEcpPlayer();
    return isPausedState(ecp?.state);
  }
  for (const id of entityIds) {
    const st = await haEntityState(id);
    if (st && isPausedState(st.state)) return true;
  }
  if (session.Id) {
    const all = await fetchJellyfinSessions();
    const live = findSessionById(all, session.Id);
    if (live?.PlayState?.IsPaused) return true;
  }
  return false;
}

/**
 * Pause every participant and block until each is confirmed paused.
 * No soft timeout — failing to pause means sync would start out of phase.
 */
async function pauseAllAndConfirm(
  sessions: JfSession[],
  entityMap: Map<string, string[]>
): Promise<void> {
  const deadline = Date.now() + PAUSE_WAIT_MS;
  await Promise.all(
    sessions.map((s) => pauseSession(s, entityMap.get(s.Id!) || haEntitiesForSession(s)))
  );

  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const pending: JfSession[] = [];
    for (const s of sessions) {
      const ok = await sessionIsPausedConfirmed(s, entityMap.get(s.Id!) || []);
      if (!ok) pending.push(s);
    }
    if (!pending.length) return;
    await Promise.all(
      pending.map((s) => pauseSession(s, entityMap.get(s.Id!) || haEntitiesForSession(s)))
    );
  }

  const still: string[] = [];
  for (const s of sessions) {
    if (!(await sessionIsPausedConfirmed(s, entityMap.get(s.Id!) || []))) {
      still.push(sessionLabel(s));
    }
  }
  if (still.length) {
    throw new SyncPlayError(
      504,
      'pause_timeout',
      `Could not confirm pause on: ${still.join(', ')}. Fix Jellyfin remote control / HA player, then retry.`
    );
  }
}

async function verifySeekLanded(
  session: JfSession,
  targetTicks: number,
  entityIds: string[]
): Promise<boolean> {
  if (sessionNeedsRokuResumeSeek(session)) return true;
  const targetSec = ticksToSeconds(targetTicks);
  const deadline = Date.now() + SEEK_VERIFY_MS;
  while (Date.now() < deadline) {
    for (const id of entityIds) {
      const st = await haEntityState(id);
      const pos = Number(st?.attributes?.media_position);
      if (Number.isFinite(pos) && Math.abs(pos - targetSec) <= SEEK_TOLERANCE_SEC) {
        return true;
      }
    }
    if (session.Id) {
      const all = await fetchJellyfinSessions();
      const live = findSessionById(all, session.Id);
      const ticks = Number(live?.PlayState?.PositionTicks) || 0;
      if (Math.abs(ticksToSeconds(ticks) - targetSec) <= SEEK_TOLERANCE_SEC) return true;
    }
    await sleep(POLL_MS);
  }
  return false;
}

async function oneShotAlign(
  sessions: JfSession[],
  itemId: string,
  targetTicks?: number
): Promise<{ targetTicks: number; participants: SyncPlayParticipant[]; note?: string }> {
  const ids = sessions.map((s) => s.Id!).filter(Boolean);
  void itemId;

  // Refuse sync if Rock U isn't actually in an active stream (avoids "align to 0").
  for (const s of sessions) {
    if (!sessionNeedsRokuResumeSeek(s)) continue;
    const ecp = await readRockUEcpPlayer();
    if (!ecp || (!isPausedState(ecp.state) && !isPlayingState(ecp.state))) {
      throw new SyncPlayError(
        409,
        'roku_not_playing',
        'Rock U is not actively playing Jellyfin — open the title on the stick first, then sync'
      );
    }
    if (
      (ecp.positionMs == null || ecp.positionMs < 2000) &&
      Number(s.PlayState?.PositionTicks) <= NEAR_ZERO_TICKS
    ) {
      // Allow near-start only when both report near start (cold align).
    }
  }

  const haPlayers = await fetchHaMediaPlayers();
  const entityMap = new Map<string, string[]>();
  for (const s of sessions) {
    if (!s.Id) continue;
    entityMap.set(s.Id, await discoverHaEntitiesForSession(s, haPlayers));
  }

  const liveTicks = await Promise.all(
    sessions.map(async (s) => {
      if (sessionNeedsRokuResumeSeek(s)) {
        const ecp = await readRockUEcpPositionTicks();
        if (ecp != null) return ecp;
      }
      return Number(s.PlayState?.PositionTicks) || 0;
    })
  );

  const ticks =
    targetTicks ?? computeSafeAlignTargetTicks(sessions, liveTicks);

  const rescueUnpause = async () => {
    await Promise.allSettled(
      sessions.map((s) => unpauseSession(s, entityMap.get(s.Id!) || haEntitiesForSession(s)))
    );
  };

  // If anything fails after we start pausing, always try to unpause — otherwise
  // devices are left in a stuck paused / half-synced error state.
  let needRescueUnpause = false;
  try {
    // 1) Pause everyone — wait until confirmed (ECP pause / HA paused / JF IsPaused)
    needRescueUnpause = true;
    await pauseAllAndConfirm(sessions, entityMap);
    await sleep(250);

    // 2) Seek non-Roku devices to the target (Rock U stays on its stream)
    const seekable = sessions.filter((s) => !isRockUSession(s));
    await Promise.all(
      seekable.map((s) => seekSessionToTicks(s, ticks, entityMap.get(s.Id!) || []))
    );

    const seekFailures: string[] = [];
    for (const s of seekable) {
      const ok = await verifySeekLanded(s, ticks, entityMap.get(s.Id!) || []);
      if (!ok) seekFailures.push(sessionLabel(s));
    }

    // 3) Unpause everyone together
    await Promise.all(
      sessions.map((s) => unpauseSession(s, entityMap.get(s.Id!) || haEntitiesForSession(s)))
    );
    needRescueUnpause = false;

    const refreshed = await fetchJellyfinSessions();
    const participants = ids
      .map((id) => findSessionById(refreshed, id))
      .filter((s): s is JfSession => Boolean(s?.Id))
      .map(toParticipant);

    const notes: string[] = [];
    if (sessions.some((s) => isRockUSession(s))) {
      notes.push('Aligned to Rock U (stick cannot seek without restarting / losing audio)');
    }
    if (seekFailures.length) {
      notes.push(
        `Seek not confirmed on ${seekFailures.join(', ')} — Jellyfin remote control may be down`
      );
    }
    return {
      targetTicks: ticks,
      participants,
      note: notes.length ? notes.join('. ') : undefined,
    };
  } finally {
    if (needRescueUnpause) await rescueUnpause();
  }
}

export async function runJellyfinSyncPlay(body: SyncPlayRequest): Promise<SyncPlayResult> {
  if (!config.jellyfin.apiKey) {
    throw new SyncPlayError(503, 'jellyfin_unconfigured', 'Jellyfin API key not configured');
  }
  const mode = body.mode;
  if (mode !== 'launch_and_align' && mode !== 'align_only') {
    throw new SyncPlayError(400, 'invalid_mode', 'mode must be launch_and_align or align_only');
  }

  if (mode === 'align_only') {
    const sessions = await fetchJellyfinSessions();
    // Verify same video (deduped physical devices), read live NP playheads, then pause → seek.
    const resolved = resolveAlignSessions(sessions, {
      itemId: body.itemId,
      targets: body.targets,
      autoDetect: body.autoDetect,
    });
    const liveTicks = await Promise.all(
      resolved.sessions.map(async (s) => {
        if (sessionNeedsRokuResumeSeek(s)) {
          const ecp = await readRockUEcpPositionTicks();
          if (ecp != null) return ecp;
        }
        return Number(s.PlayState?.PositionTicks) || 0;
      })
    );
    let targetTicks = computeSafeAlignTargetTicks(resolved.sessions, liveTicks);
    const hasRoku = resolved.sessions.some((s) => sessionNeedsRokuResumeSeek(s));
    const npHint =
      typeof body.targetPositionSec === 'number' && Number.isFinite(body.targetPositionSec)
        ? secondsToTicks(Math.max(0, body.targetPositionSec))
        : null;
    // Don't let an NP hint pull past Rock U — that would require a destructive stick seek.
    if (!hasRoku && npHint != null && npHint > targetTicks) targetTicks = npHint;
    const aligned = await oneShotAlign(resolved.sessions, resolved.itemId, targetTicks);
    const suffix = aligned.note ? ` — ${aligned.note}` : '';
    return {
      ok: true,
      mode,
      targetTicks: aligned.targetTicks,
      participants: aligned.participants,
      message: `Synced ${aligned.participants.length} devices to ${ticksToSeconds(aligned.targetTicks).toFixed(1)}s${suffix}`,
    };
  }

  // launch_and_align
  const itemId = String(body.itemId || '').trim();
  if (!itemId) {
    throw new SyncPlayError(400, 'item_required', 'itemId is required for Sync play');
  }
  const targets = Array.isArray(body.targets) ? body.targets : [];
  if (targets.length < 2) {
    throw new SyncPlayError(400, 'need_two_targets', 'Select at least two devices for Sync play');
  }

  const itemTitle = itemId;
  const resolvedTargets: Array<{ sessionId: string; label: string; family: string }> = [];
  for (const t of targets) {
    const row = await ensureSessionForTarget(t, itemId, itemTitle);
    resolvedTargets.push({
      ...row,
      family: jellyfinSyncDeviceFamily(t.rokuDeviceId || t.androidTvDeviceId || t.label || row.label),
    });
  }
  // Drop duplicate physical devices (Rock U session + Rock U Roku launch).
  const uniqueTargets = [
    ...new Map(resolvedTargets.map((t) => [t.family || t.sessionId, t])).values(),
  ];
  if (uniqueTargets.length < 2) {
    throw new SyncPlayError(
      400,
      'need_two_targets',
      'Select at least two different devices (duplicates like Rock U / Streaming Stick were merged)'
    );
  }

  // PlayNow only when a session is not already on this item (never restart Rock U).
  const already = await fetchJellyfinSessions();
  for (const t of uniqueTargets) {
    const live = findSessionById(already, t.sessionId);
    if (live?.NowPlayingItem?.Id === itemId) continue;
    // Skip PlayNow on Rock U — Session PlayNow is ignored or restarts from 0.
    if (t.family === 'rock-u') continue;
    await playNow(t.sessionId, itemId);
    await sleep(150);
  }

  const playing = await waitForSessionPlayingItem(
    uniqueTargets.map((t) => t.sessionId),
    itemId,
    uniqueTargets.map((t) => t.label)
  );

  const liveTicks = await Promise.all(
    playing.map(async (s) => {
      if (sessionNeedsRokuResumeSeek(s)) {
        const ecp = await readRockUEcpPositionTicks();
        if (ecp != null) return ecp;
      }
      return Number(s.PlayState?.PositionTicks) || 0;
    })
  );
  const targetFromLive = computeSafeAlignTargetTicks(playing, liveTicks);
  const aligned = await oneShotAlign(playing, itemId, targetFromLive);
  const suffix = aligned.note ? ` — ${aligned.note}` : '';
  return {
    ok: true,
    mode,
    targetTicks: aligned.targetTicks,
    participants: aligned.participants,
    message: `Playing and synced ${aligned.participants.length} devices to ${ticksToSeconds(aligned.targetTicks).toFixed(1)}s${suffix}`,
  };
}
