/**
 * Keep Audiobookshelf media progress in sync while the hub casts a book to HA.
 * Reads HA media_player position → POST /api/session/:id/sync → close on idle/stop.
 */
import { config } from '../config.js';
import { upstreamJson } from './http.js';
import {
  closeAbsPlaySession,
  setAbsMediaProgress,
  syncAbsPlaySession,
} from './audiobookshelfClient.js';

type HaState = {
  entity_id: string;
  state: string;
  attributes?: {
    media_position?: number;
    media_position_updated_at?: string;
    media_title?: string;
    media_content_id?: string;
  };
};

export type AbsCastSession = {
  sessionId: string;
  itemId: string;
  entityId: string;
  /** Book timeline offset (seconds) at the start of the currently cast track. */
  trackStartOffset: number;
  title: string;
  duration: number | null;
  startedAt: number;
  lastBookTime: number;
  lastSyncAt: number;
  idleTicks: number;
};

let active: AbsCastSession | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;

const SYNC_MS = 12_000;
const IDLE_CLOSE_TICKS = 3;

const haHeaders = () => ({
  Authorization: `Bearer ${config.ha.token}`,
  'Content-Type': 'application/json',
});

function estimatedHaPosition(st: HaState): number {
  const base = Number(st.attributes?.media_position || 0) || 0;
  if (st.state !== 'playing' || !st.attributes?.media_position_updated_at) return base;
  const updated = Date.parse(st.attributes.media_position_updated_at);
  if (!Number.isFinite(updated)) return base;
  return Math.max(0, base + (Date.now() - updated) / 1000);
}

async function fetchHaState(entityId: string): Promise<HaState | null> {
  if (!config.ha.token) return null;
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as HaState;
}

function scheduleNext(ms = SYNC_MS) {
  if (stopped || !active) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void tick();
  }, ms);
  timer.unref?.();
}

async function tick() {
  timer = null;
  const cast = active;
  if (!cast || stopped) return;

  const st = await fetchHaState(cast.entityId);
  if (!st) {
    scheduleNext();
    return;
  }

  const playing = st.state === 'playing' || st.state === 'paused' || st.state === 'buffering';
  if (!playing) {
    cast.idleTicks += 1;
    if (cast.idleTicks >= IDLE_CLOSE_TICKS) {
      await closeActiveAbsCast('idle');
      return;
    }
    scheduleNext(8000);
    return;
  }

  cast.idleTicks = 0;
  const withinTrack = estimatedHaPosition(st);
  const bookTime = Math.max(0, cast.trackStartOffset + withinTrack);
  const capped =
    cast.duration && cast.duration > 0 ? Math.min(bookTime, cast.duration) : bookTime;

  const delta = Math.max(0, capped - cast.lastBookTime);
  // Only sync when we've moved or every other idle-safe tick while paused.
  const moved = Math.abs(capped - cast.lastBookTime) >= 2;
  const due = Date.now() - cast.lastSyncAt >= SYNC_MS - 500;
  if ((moved || due) && cast.sessionId) {
    const r = await syncAbsPlaySession(cast.sessionId, {
      currentTime: capped,
      timeListened: Math.min(delta || SYNC_MS / 1000, SYNC_MS / 1000 + 2),
      duration: cast.duration ?? undefined,
    });
    if (r.ok) {
      cast.lastBookTime = capped;
      cast.lastSyncAt = Date.now();
    }
  }

  scheduleNext();
}

export function getActiveAbsCast(): AbsCastSession | null {
  return active ? { ...active } : null;
}

export function registerAbsCast(input: {
  sessionId: string;
  itemId: string;
  entityId: string;
  trackStartOffset: number;
  title: string;
  duration?: number | null;
  currentTime?: number;
}) {
  // Replace any prior hub cast so we don't leak sessions.
  if (active?.sessionId && active.sessionId !== input.sessionId) {
    void closeAbsPlaySession(active.sessionId, {
      currentTime: active.lastBookTime,
      timeListened: 0,
    });
  }
  active = {
    sessionId: input.sessionId,
    itemId: input.itemId,
    entityId: input.entityId,
    trackStartOffset: Math.max(0, input.trackStartOffset || 0),
    title: input.title || 'Audiobook',
    duration: typeof input.duration === 'number' ? input.duration : null,
    startedAt: Date.now(),
    lastBookTime: Math.max(0, Number(input.currentTime) || input.trackStartOffset || 0),
    lastSyncAt: 0,
    idleTicks: 0,
  };
  stopped = false;
  scheduleNext(4000);
}

export async function closeActiveAbsCast(reason = 'stop'): Promise<AbsCastSession | null> {
  const cast = active;
  active = null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!cast) return null;

  // Final HA sample when still available.
  let bookTime = cast.lastBookTime;
  const st = await fetchHaState(cast.entityId);
  if (st && (st.state === 'playing' || st.state === 'paused' || st.state === 'buffering')) {
    bookTime = Math.max(0, cast.trackStartOffset + estimatedHaPosition(st));
  }
  if (cast.duration && cast.duration > 0) {
    bookTime = Math.min(bookTime, cast.duration);
  }

  await closeAbsPlaySession(cast.sessionId, {
    currentTime: bookTime,
    timeListened: Math.max(0, bookTime - cast.lastBookTime),
    duration: cast.duration ?? undefined,
  });

  // Belt-and-suspenders: persist via media progress too (helps if session already gone).
  await setAbsMediaProgress(cast.itemId, {
    currentTime: bookTime,
    duration: cast.duration || 0,
  }).catch(() => undefined);

  console.log(
    `[abs-cast] closed session ${cast.sessionId} (${reason}) @ ${bookTime.toFixed(1)}s — ${cast.title}`
  );
  return { ...cast, lastBookTime: bookTime };
}

export function startAbsCastProgressSync() {
  stopped = false;
  if (active) scheduleNext(2000);
}

export function stopAbsCastProgressSync() {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (active) {
    void closeActiveAbsCast('shutdown');
  }
}
