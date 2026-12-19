/**
 * Synthetic session iterator for native streaming apps.
 *
 * HA / Roku ECP rarely expose a stable per-title content id. When the same app
 * drops out of Now Playing and returns shortly after, bump a generation so sticky
 * corrections / fingerprints / binge prompts do not cross-contaminate shows.
 */
import { canonicalizeAppKey, normalizeAppKey } from './nowPlayingHistory.js';

/** Ignore sub-second HA flicker. */
export const NATIVE_PRESENCE_REGAIN_MIN_MS = 3_000;
/** Gaps longer than this still bump generation (new session) but are outside binge suggest. */
export const NATIVE_PRESENCE_REGAIN_MAX_MS = 2 * 60 * 60 * 1000;

export type NativeAppPresenceSlot = {
  entityId: string;
  appKey: string;
  generation: number;
  lostAt: number | null;
  lastSeenAt: number;
};

const byEntity = new Map<string, NativeAppPresenceSlot>();
let lastPresentEntityId: string | null = null;

export function resetNativeAppPresenceForTests(): void {
  byEntity.clear();
  lastPresentEntityId = null;
}

export function getNativeAppPresence(entityId: string): NativeAppPresenceSlot | null {
  return byEntity.get(entityId) || null;
}

export function getNativeAppPresenceGeneration(entityId: string | null | undefined): number | null {
  if (!entityId) return null;
  const slot = byEntity.get(entityId);
  return slot && slot.generation > 0 ? slot.generation : null;
}

function markLost(entityId: string, now: number): NativeAppPresenceSlot | null {
  const slot = byEntity.get(entityId);
  if (!slot) return null;
  if (slot.lostAt == null) {
    slot.lostAt = now;
  }
  return slot;
}

/**
 * Observe whether a media_player + native app is currently the NP signal.
 * Returns the session generation (bumped on same-app regain after a gap).
 */
export function noteNativeAppPresence(input: {
  entityId: string;
  appName?: string | null;
  present: boolean;
  now?: number;
}): { generation: number; bumped: boolean; appKey: string } {
  const now = input.now ?? Date.now();
  const entityId = (input.entityId || '').trim();
  if (!entityId) return { generation: 0, bumped: false, appKey: '' };

  if (!input.present) {
    const slot = markLost(entityId, now);
    return {
      generation: slot?.generation ?? 0,
      bumped: false,
      appKey: slot?.appKey ?? '',
    };
  }

  const appKey =
    canonicalizeAppKey(input.appName) ||
    normalizeAppKey(input.appName) ||
    (input.appName || '').trim().toLowerCase() ||
    'unknown';
  lastPresentEntityId = entityId;

  const prev = byEntity.get(entityId);
  if (!prev || prev.appKey !== appKey) {
    const slot: NativeAppPresenceSlot = {
      entityId,
      appKey,
      generation: 1,
      lostAt: null,
      lastSeenAt: now,
    };
    byEntity.set(entityId, slot);
    return { generation: 1, bumped: Boolean(prev && prev.appKey !== appKey), appKey };
  }

  let bumped = false;
  if (prev.lostAt != null) {
    const gap = now - prev.lostAt;
    if (gap >= NATIVE_PRESENCE_REGAIN_MIN_MS) {
      prev.generation += 1;
      bumped = true;
    }
    prev.lostAt = null;
  }
  prev.lastSeenAt = now;
  byEntity.set(entityId, prev);

  return { generation: prev.generation, bumped, appKey };
}

/** Call when the NP pool has no candidate at all. */
export function noteNoNowPlaying(now = Date.now()): void {
  if (lastPresentEntityId) {
    noteNativeAppPresence({
      entityId: lastPresentEntityId,
      present: false,
      now,
    });
  }
}
