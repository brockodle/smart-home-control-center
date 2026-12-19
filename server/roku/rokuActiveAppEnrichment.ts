import { config } from '../config.js';
import { isWeakCastTitle } from '../lib/jellyfinHaEnrichment.js';
import { hasNativeSessionOverride } from '../lib/nowPlayingCorrections.js';
import { getNativeAppPresenceGeneration } from '../lib/nativeAppPresence.js';
import { createRokuEcpClient } from './rokuEcpClient.js';
import {
  getRokuDeviceById,
  haEntitiesForRokuDevice,
  readServicesRoku,
} from './rokuDeviceRegistry.js';
import type { RokuDeviceConfig } from './rokuTypes.js';

const CACHE_TTL_MS = 8_000;
/** Hulu/Roku mid-rolls often report ~30–120s as `<duration>`; keep the episode length. */
export const ROKU_AD_DURATION_MAX_MS = 3 * 60 * 1000;
/** Ignore mid-play ECP position snaps backward more than this. */
export const ROKU_POSITION_BACKJUMP_MS = 15_000;

type CacheEntry = {
  at: number;
  appId: string | null;
  appName: string | null;
  /** ECP active-app `type` (e.g. home). */
  appType: string | null;
  title: string | null;
  /** ECP media-player content id (YouTube video id when present). */
  contentId: string | null;
  playerState: string | null;
  positionMs: number | null;
  durationMs: number | null;
  isLive: boolean;
};

const cache = new Map<string, CacheEntry>();

const ecp = createRokuEcpClient();

function attrText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** HA/ECP labels that mean the Roku shell — not a streaming channel. */
export function isGenericRokuShellApp(name: string | null | undefined): boolean {
  const n = (name || '').trim().toLowerCase();
  if (!n) return true;
  if (n === 'roku' || n === 'home' || n === 'native ui' || n === 'roku home') return true;
  if (n === 'roku dynamic menu') return true;
  return /^roku\b.*\b(menu|home|shell|ui)\b/.test(n);
}

function usableEcpTitle(title: string | null, appName: string | null): string | null {
  if (!title?.trim()) return null;
  const t = title.trim();
  if (appName && t.toLowerCase() === appName.toLowerCase()) return null;
  // media-player often falls back to plugin/channel name — treat as non-title.
  if (/^(netflix|hulu|disney|max|prime|youtube|jellyfin|roku)/i.test(t)) return null;
  if (isGenericRokuShellApp(t)) return null;
  return t;
}

export function ecpPlayerIsIdle(playerState: string | null): boolean {
  if (!playerState) return true;
  return /^(none|close|close\.|dead)$/i.test(playerState.trim());
}

type PlayheadInfo = {
  playerState: string | null;
  positionMs: number | null;
  durationMs: number | null;
  isLive: boolean;
  /** Cache sample time (ms since epoch); preferred over receive-time for the position clock. */
  at?: number;
};

/**
 * Real playback on the stick — not an app menu / browse screen.
 * VOD prefers a finite duration; position ticks also count. Live only needs play/pause.
 * `allowWithoutDuration` keeps an Identify session active when DRM apps omit ticks.
 */
export function ecpIndicatesActivePlayback(
  info: PlayheadInfo,
  opts?: { allowWithoutDuration?: boolean }
): boolean {
  if (ecpPlayerIsIdle(info.playerState)) return false;
  if (!/^(play|pause)/i.test((info.playerState || '').trim())) return false;
  if (info.isLive) return true;
  if (typeof info.durationMs === 'number' && info.durationMs > 0) return true;
  if (typeof info.positionMs === 'number' && info.positionMs > 0) return true;
  return Boolean(opts?.allowWithoutDuration);
}

/** Need app identity filled / refreshed from ECP. */
export function needsRokuAppIdentity(
  state: string,
  attrs?: { app_name?: unknown; app_id?: unknown; source?: unknown } | null
): boolean {
  if (state !== 'on' && state !== 'playing' && state !== 'paused' && state !== 'idle') {
    return false;
  }
  const app = attrText(attrs?.app_name);
  // Real channel already known — skip identity refresh (title may still need work).
  if (app && !isGenericRokuShellApp(app)) return false;
  // Empty or generic "Roku" / home shell — HA often stamps these while Hulu is open.
  return true;
}

/** Need a real media title (app may already be known). */
export function needsRokuTitleEnrichment(
  state: string,
  attrs?: {
    app_name?: unknown;
    app_id?: unknown;
    source?: unknown;
    media_title?: unknown;
  } | null
): boolean {
  if (state !== 'on' && state !== 'playing' && state !== 'paused' && state !== 'idle') {
    return false;
  }
  return isWeakCastTitle(attrs);
}

/** Playhead from ECP while the stick is on — including demoted idle + open channel. */
export function needsRokuProgressEnrichment(
  state: string,
  attrs?: { app_name?: unknown; app_id?: unknown; source?: unknown } | null
): boolean {
  if (state === 'on' || state === 'playing' || state === 'paused') return true;
  // After we demote menu sessions to idle, keep polling so a real playhead re-activates NP.
  if (state === 'idle') {
    const app =
      attrText(attrs?.app_name) || attrText(attrs?.app_id) || attrText(attrs?.source);
    return Boolean(app && !isGenericRokuShellApp(app));
  }
  return false;
}

/** Identity, title, or playhead — any reason to hit ECP for this entity. */
export function needsRokuEcpPoll(
  state: string,
  attrs?: {
    app_name?: unknown;
    app_id?: unknown;
    source?: unknown;
    media_title?: unknown;
  } | null
): boolean {
  return (
    needsRokuAppIdentity(state, attrs) ||
    needsRokuTitleEnrichment(state, attrs) ||
    needsRokuProgressEnrichment(state, attrs)
  );
}

/** @deprecated use needsRokuAppIdentity / needsRokuTitleEnrichment / needsRokuProgressEnrichment */
export function needsRokuAppEnrichment(
  state: string,
  attrs?: {
    app_name?: unknown;
    app_id?: unknown;
    source?: unknown;
    media_title?: unknown;
  } | null
): boolean {
  return needsRokuAppIdentity(state, attrs) || needsRokuTitleEnrichment(state, attrs);
}

/**
 * Prefer a stable VOD length/position across ad pods and flaky ECP samples.
 * Reset when the channel changes or the player goes idle (caller passes prev=null).
 */
export function stabilizeRokuPlayhead(
  prev: { durationMs: number | null; positionMs: number | null } | null,
  incoming: PlayheadInfo
): { durationMs: number | null; positionMs: number | null } {
  if (incoming.isLive || ecpPlayerIsIdle(incoming.playerState)) {
    return { durationMs: null, positionMs: null };
  }
  const prevDur = prev?.durationMs && prev.durationMs > 0 ? prev.durationMs : null;
  const incomingDur =
    incoming.durationMs && incoming.durationMs > 0 ? incoming.durationMs : null;
  const looksLikeAd =
    Boolean(
      prevDur &&
        prevDur > ROKU_AD_DURATION_MAX_MS &&
        incomingDur &&
        incomingDur <= ROKU_AD_DURATION_MAX_MS &&
        incomingDur < prevDur * 0.5
    );

  let durationMs = incomingDur || prevDur;
  if (looksLikeAd && prevDur) durationMs = prevDur;
  else if (incomingDur && prevDur && incomingDur > prevDur) durationMs = incomingDur;
  else if (!incomingDur && prevDur) durationMs = prevDur;

  const prevPos = prev?.positionMs;
  const incomingPos = incoming.positionMs;
  let positionMs = incomingPos;
  if (looksLikeAd && prevPos != null) {
    positionMs = prevPos;
  } else if (
    prevPos != null &&
    incomingPos != null &&
    incomingPos + ROKU_POSITION_BACKJUMP_MS < prevPos &&
    incomingPos > 5_000
  ) {
    positionMs = prevPos;
  }

  return { durationMs: durationMs ?? null, positionMs: positionMs ?? null };
}

/** Keep prior clock when ECP republishes the same frozen position (avoids seek-bar sawtooth). */
const ROKU_POSITION_CLOCK_SLOP_SEC = 0.75;

function stampRokuPlayheadClock(
  attrs: Record<string, unknown>,
  positionSec: number,
  now: Date
): void {
  const prevPos = Number(attrs.media_position);
  const prevAt = attrs.media_position_updated_at;
  const unchanged =
    Number.isFinite(prevPos) && Math.abs(prevPos - positionSec) <= ROKU_POSITION_CLOCK_SLOP_SEC;
  attrs.media_position = positionSec;
  if (unchanged && typeof prevAt === 'string' && prevAt.trim()) {
    attrs.media_position_updated_at = prevAt;
    return;
  }
  attrs.media_position_updated_at = now.toISOString();
}

/** Copy ECP position/duration onto HA-shaped attrs, or clear a stale bar. */
export function applyRokuEcpPlayhead(
  attrs: Record<string, unknown>,
  info: PlayheadInfo,
  now = new Date(),
  opts?: { allowWithoutDuration?: boolean }
): void {
  const active = ecpIndicatesActivePlayback(info, opts);
  // Menus / browse screens must never keep a leftover timebar.
  if (!active || info.isLive) {
    delete attrs.media_position;
    delete attrs.media_duration;
    delete attrs.media_position_updated_at;
    return;
  }
  const durationMs = info.durationMs;
  const hasDuration = typeof durationMs === 'number' && durationMs > 0;
  const hasPosition = typeof info.positionMs === 'number' && info.positionMs >= 0;
  if (!hasDuration && !hasPosition) {
    delete attrs.media_position;
    delete attrs.media_duration;
    delete attrs.media_position_updated_at;
    return;
  }
  if (hasDuration) {
    const durationSec = durationMs / 1000;
    const positionSec = Math.min(Math.max(0, (info.positionMs || 0) / 1000), durationSec);
    attrs.media_duration = durationSec;
    stampRokuPlayheadClock(attrs, positionSec, now);
    return;
  }
  // Position-only (DRM apps often omit <duration>) — TMDB runtime fills the bar later.
  const positionSec = Math.max(0, (info.positionMs || 0) / 1000);
  stampRokuPlayheadClock(attrs, positionSec, now);
  delete attrs.media_duration;
}

/**
 * Map ECP playback onto HA state. App-open menus become idle so NP does not
 * latch on "Hulu is open"; only a real playhead (or live play/pause) is active.
 * Identify overrides keep the session in the NP pool even when DRM apps omit ticks.
 */
export function applyRokuEcpPlaybackState(
  ent: { state: string },
  info: PlayheadInfo & {
    appName?: string | null;
    appType?: string | null;
    hasSessionOverride?: boolean;
  }
): void {
  const homeShell =
    (info.appType || '').toLowerCase() === 'home' || isGenericRokuShellApp(info.appName);
  if (homeShell && ecpPlayerIsIdle(info.playerState)) {
    if (ent.state === 'playing' || ent.state === 'paused' || ent.state === 'on') {
      ent.state = 'idle';
    }
    return;
  }
  if (
    ecpIndicatesActivePlayback(info, { allowWithoutDuration: Boolean(info.hasSessionOverride) })
  ) {
    ent.state = /pause/i.test((info.playerState || '').trim()) ? 'paused' : 'playing';
    return;
  }
  if (info.hasSessionOverride && !homeShell) {
    if (ent.state === 'idle' || ent.state === 'off' || ent.state === 'standby') {
      ent.state = 'on';
    }
    return;
  }
  // Channel open but no trackable playhead (browse / episode picker / ads without
  // a lasting duration sample yet) — not Now Playing.
  if (ent.state === 'playing' || ent.state === 'paused' || ent.state === 'on') {
    ent.state = 'idle';
  }
}

export function rokuDeviceIdForHaEntity(entityId: string): string | null {
  const { devices } = readServicesRoku();
  for (const d of devices) {
    if (!d.enabled) continue;
    if (haEntitiesForRokuDevice(d.id).includes(entityId)) return d.id;
  }
  return null;
}

async function readActiveCached(device: RokuDeviceConfig): Promise<CacheEntry> {
  const cached = cache.get(device.id);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;

  let entry: CacheEntry = {
    at: Date.now(),
    appId: null,
    appName: null,
    appType: null,
    title: null,
    contentId: null,
    playerState: null,
    positionMs: null,
    durationMs: null,
    isLive: false,
  };
  try {
    const [active, player] = await Promise.all([
      ecp.activeApp(device).catch(() => null),
      ecp.mediaPlayer(device).catch(() => null),
    ]);
    const playerState = player?.state || null;
    const isLive = Boolean(player?.isLive);
    const sameSession =
      Boolean(cached?.appId && active?.id && cached.appId === active.id) &&
      !ecpPlayerIsIdle(playerState);
    const stable = stabilizeRokuPlayhead(sameSession && cached ? cached : null, {
      playerState,
      positionMs: player?.positionMs ?? null,
      durationMs: player?.durationMs ?? null,
      isLive,
    });
    entry = {
      at: Date.now(),
      appId: active?.id || null,
      appName: active?.name || null,
      appType: active?.type || null,
      title: usableEcpTitle(player?.title || null, active?.name || null),
      contentId: player?.contentId || null,
      playerState,
      positionMs: stable.positionMs,
      durationMs: stable.durationMs,
      isLive,
    };
  } catch {
    /* leave empty */
  }
  cache.set(device.id, entry);
  return entry;
}

export type EnrichableHaEntity = {
  entity_id: string;
  state: string;
  attributes?: {
    app_name?: unknown;
    app_id?: unknown;
    source?: unknown;
    media_title?: unknown;
    [key: string]: unknown;
  };
};

/**
 * Fill Rock U app/title from ECP when HA is blank/generic, and copy
 * media-player position/duration for a display-only Now Playing timebar.
 */
export async function enrichHaEntitiesWithRokuApps(
  entities: EnrichableHaEntity[]
): Promise<void> {
  if (!config.roku.enabled) return;
  const { featureEnabled, devices } = readServicesRoku();
  if (!featureEnabled || !devices.some((d) => d.enabled)) return;

  const jobs: Array<Promise<void>> = [];
  const seenDevices = new Set<string>();

  for (const e of entities) {
    if (!e.entity_id.startsWith('media_player.')) continue;
    if (!needsRokuEcpPoll(e.state, e.attributes)) continue;
    const deviceId = rokuDeviceIdForHaEntity(e.entity_id);
    if (!deviceId || seenDevices.has(deviceId)) continue;
    seenDevices.add(deviceId);

    jobs.push(
      (async () => {
        let device: RokuDeviceConfig;
        try {
          device = getRokuDeviceById(deviceId);
        } catch {
          return;
        }
        const info = await readActiveCached(device);
        if (
          !info.appId &&
          !info.appName &&
          !info.title &&
          !info.appType &&
          !info.playerState
        ) {
          return;
        }
        const hasSessionOverride = hasNativeSessionOverride({
          appName: info.appName,
          presenceGeneration: getNativeAppPresenceGeneration(
            entities.find((row) => rokuDeviceIdForHaEntity(row.entity_id) === deviceId)
              ?.entity_id
          ),
        });
        for (const ent of entities) {
          if (rokuDeviceIdForHaEntity(ent.entity_id) !== deviceId) continue;
          if (!needsRokuEcpPoll(ent.state, ent.attributes)) continue;
          if (!ent.attributes) ent.attributes = {};
          // Always prefer live ECP identity over stale HA "Roku" / empty app.
          if (info.appId) ent.attributes.app_id = info.appId;
          if (info.appName) ent.attributes.app_name = info.appName;
          if (info.title && isWeakCastTitle(ent.attributes)) {
            ent.attributes.media_title = info.title;
          }
          // YouTube on Roku rarely has media_content_id in HA — copy ECP when present.
          if (info.contentId && !attrText(ent.attributes.media_content_id)) {
            ent.attributes.media_content_id = info.contentId;
          }
          ent.attributes.ecp_player_state = info.playerState || '';
          const overrideHere =
            hasSessionOverride ||
            hasNativeSessionOverride({
              appName: info.appName || attrText(ent.attributes.app_name),
              presenceGeneration: getNativeAppPresenceGeneration(ent.entity_id),
            });
          applyRokuEcpPlayhead(ent.attributes, info, new Date(info.at), {
            allowWithoutDuration: overrideHere,
          });
          applyRokuEcpPlaybackState(ent, {
            playerState: info.playerState,
            positionMs: info.positionMs,
            durationMs: info.durationMs,
            isLive: info.isLive,
            appName: info.appName,
            appType: info.appType,
            hasSessionOverride: overrideHere,
          });
        }
      })()
    );
  }

  if (jobs.length) await Promise.all(jobs);
}

/** Test helper — clear ECP enrichment cache. */
export function clearRokuActiveAppCache(): void {
  cache.clear();
}
