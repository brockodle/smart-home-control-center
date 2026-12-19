/**
 * Album / multi-track queue for Jellyfin → HA cast.
 * Chromecast play_media is one URL at a time; we advance when a track ends.
 */
import { config } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';
import { jellyfinAudioStreamUrl, jellyfinItemImageUrl } from './jellyfinCast.js';

export type JellyfinCastTrack = {
  itemId: string;
  title: string;
  artist: string;
  coverItemId: string;
  /** Track length from Jellyfin when known. */
  durationSec: number | null;
};

export type JellyfinCastPlaylistDto = {
  entityId: string;
  index: number;
  trackCount: number;
  albumTitle: string | null;
  tracks: Array<{
    itemId: string;
    title: string;
    artist: string;
    durationSec: number | null;
  }>;
};

type ActiveQueue = {
  entityId: string;
  tracks: JellyfinCastTrack[];
  index: number;
  albumTitle: string | null;
  seenPlaying: boolean;
  idleTicks: number;
  lastPos: number;
  /** Latched while playing near duration — Cast often zeroes position on idle. */
  wasNearEnd: boolean;
  startedAt: number;
};

type HaState = {
  entity_id: string;
  state: string;
  attributes?: {
    media_position?: number;
    media_duration?: number;
    media_position_updated_at?: string;
    media_title?: string;
    media_content_id?: string;
    media_content_type?: string;
  };
};

export type JellyfinCastTickDecision =
  | { action: 'wait' }
  | { action: 'advance' }
  | { action: 'stop'; reason: string };

const POLL_MS = 4_000;
const IDLE_STOP_TICKS = 4;

let active: ActiveQueue | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
let advancing = false;

function estimatedHaPosition(st: HaState): number {
  const base = Number(st.attributes?.media_position || 0) || 0;
  if (st.state !== 'playing' || !st.attributes?.media_position_updated_at) return base;
  const updated = Date.parse(st.attributes.media_position_updated_at);
  if (!Number.isFinite(updated)) return base;
  return Math.max(0, base + (Date.now() - updated) / 1000);
}

function contentLooksLikeOurs(contentId: string | null | undefined, itemId: string): boolean {
  const id = (contentId || '').toLowerCase();
  if (!id) return false;
  if (!id.includes('/audio/')) return false;
  return id.includes(encodeURIComponent(itemId).toLowerCase()) || id.includes(itemId.toLowerCase());
}

function contentLooksLikeForeignMedia(contentId: string | null | undefined): boolean {
  const id = (contentId || '').toLowerCase().trim();
  if (!id) return false;
  // Another app / stream that isn't our Jellyfin Audio URL.
  if (id.includes('/audio/')) return false;
  if (id.startsWith('http') || id.startsWith('https') || id.includes(':')) return true;
  return false;
}

function nearTrackEnd(position: number, durationSec: number | null): boolean {
  if (!(durationSec && durationSec > 8)) return false;
  return position >= Math.max(durationSec - 2.5, durationSec * 0.92);
}

/**
 * Pure tick decision for tests + poller.
 * `lastPos` should be the last known position while this track was active.
 */
export function decideJellyfinCastTick(input: {
  state: string;
  position: number;
  /** Prefer HA media_duration; fall back to Jellyfin track length. */
  durationSec: number | null;
  contentId?: string | null;
  currentItemId: string;
  seenPlaying: boolean;
  idleTicks: number;
  wasNearEnd: boolean;
  hasNext: boolean;
  /** Seconds since this track was cast (avoid advancing during start-up idle). */
  trackAgeMs: number;
}): {
  decision: JellyfinCastTickDecision;
  seenPlaying: boolean;
  idleTicks: number;
  lastPos: number;
  wasNearEnd: boolean;
} {
  const state = (input.state || '').toLowerCase();
  const playing = state === 'playing' || state === 'paused' || state === 'buffering';
  const idle =
    state === 'idle' ||
    state === 'off' ||
    state === 'standby' ||
    state === 'unavailable' ||
    state === 'unknown' ||
    !state;

  let seenPlaying = input.seenPlaying;
  let idleTicks = input.idleTicks;
  let lastPos = Math.max(0, input.position);
  let wasNearEnd = input.wasNearEnd || nearTrackEnd(lastPos, input.durationSec);

  if (
    seenPlaying &&
    contentLooksLikeForeignMedia(input.contentId) &&
    !contentLooksLikeOurs(input.contentId, input.currentItemId)
  ) {
    return {
      decision: { action: 'stop', reason: 'foreign_media' },
      seenPlaying,
      idleTicks,
      lastPos,
      wasNearEnd,
    };
  }

  if (playing) {
    idleTicks = 0;
    if (
      contentLooksLikeOurs(input.contentId, input.currentItemId) ||
      !input.contentId ||
      input.trackAgeMs > 2_500
    ) {
      seenPlaying = true;
    }
    if (nearTrackEnd(lastPos, input.durationSec)) wasNearEnd = true;
    if (seenPlaying && input.hasNext && wasNearEnd) {
      // Require content to still be this track (or unset). After we cast the next
      // URL, HA may briefly keep the old position — don't skip ahead again.
      const ours = contentLooksLikeOurs(input.contentId, input.currentItemId);
      if (ours || !input.contentId) {
        return { decision: { action: 'advance' }, seenPlaying, idleTicks, lastPos, wasNearEnd };
      }
    }
    return { decision: { action: 'wait' }, seenPlaying, idleTicks, lastPos, wasNearEnd };
  }

  if (idle) {
    // Still launching — Cast often sits idle for a moment before buffering.
    if (!seenPlaying) {
      if (input.trackAgeMs < 12_000) {
        return { decision: { action: 'wait' }, seenPlaying, idleTicks: 0, lastPos, wasNearEnd };
      }
      return {
        decision: { action: 'stop', reason: 'never_started' },
        seenPlaying,
        idleTicks,
        lastPos,
        wasNearEnd,
      };
    }

    idleTicks += 1;
    const finished =
      wasNearEnd || nearTrackEnd(input.position > 1 ? input.position : lastPos, input.durationSec);
    // No reliable duration: treat idle after meaningful playback as end (Cast often zeroes position).
    const finishedNoDur =
      !(input.durationSec && input.durationSec > 8) &&
      seenPlaying &&
      idleTicks >= 2 &&
      input.trackAgeMs > 12_000 &&
      (wasNearEnd || lastPos > 20);

    if (input.hasNext && (finished || finishedNoDur)) {
      return { decision: { action: 'advance' }, seenPlaying, idleTicks, lastPos, wasNearEnd: true };
    }
    if (!input.hasNext && (finished || finishedNoDur || idleTicks >= 2)) {
      return {
        decision: { action: 'stop', reason: 'queue_complete' },
        seenPlaying,
        idleTicks,
        lastPos,
        wasNearEnd,
      };
    }
    if (idleTicks >= IDLE_STOP_TICKS) {
      return {
        decision: { action: 'stop', reason: 'user_stop' },
        seenPlaying,
        idleTicks,
        lastPos,
        wasNearEnd,
      };
    }
    return { decision: { action: 'wait' }, seenPlaying, idleTicks, lastPos, wasNearEnd };
  }

  return { decision: { action: 'wait' }, seenPlaying, idleTicks, lastPos, wasNearEnd };
}

async function fetchHaState(entityId: string): Promise<HaState | null> {
  if (!config.ha.token) return null;
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as HaState;
}

export async function playJellyfinTrackOnHa(
  entityId: string,
  track: JellyfinCastTrack
): Promise<{ ok: boolean; status?: number; error?: string; streamUrl?: string }> {
  if (!config.ha.token) {
    return { ok: false, status: 503, error: 'Set HA_TOKEN in .env to cast to speakers' };
  }
  const streamUrl = jellyfinAudioStreamUrl(track.itemId);
  const imageUrl = jellyfinItemImageUrl(track.coverItemId || track.itemId, 400);
  const play = await upstreamJson(
    `${config.ha.url}/api/services/media_player/play_media`,
    {
      method: 'POST',
      headers: haHeaders(),
      body: JSON.stringify({
        entity_id: entityId,
        media_content_id: streamUrl,
        media_content_type: 'music',
        extra: {
          metadata: {
            metadataType: 3,
            title: track.title,
            artist: track.artist,
            images: [{ url: imageUrl }],
          },
        },
      }),
    },
    20_000
  );
  if (!play.ok) {
    return {
      ok: false,
      status: play.status || 502,
      error: play.error || play.text || 'Home Assistant play_media failed',
    };
  }
  return { ok: true, streamUrl };
}

function scheduleNext(ms = POLL_MS) {
  if (stopped || !active) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void tick();
  }, ms);
  timer.unref?.();
}

async function advanceTo(index: number): Promise<boolean> {
  const q = active;
  if (!q || index < 0 || index >= q.tracks.length) return false;
  const track = q.tracks[index]!;
  advancing = true;
  try {
    const r = await playJellyfinTrackOnHa(q.entityId, track);
    if (!r.ok) {
      console.warn(`[jellyfin-cast] advance failed: ${r.error}`);
      return false;
    }
    q.index = index;
    q.seenPlaying = false;
    q.idleTicks = 0;
    q.lastPos = 0;
    q.wasNearEnd = false;
    q.startedAt = Date.now();
    console.log(
      `[jellyfin-cast] track ${index + 1}/${q.tracks.length}: ${track.title} → ${q.entityId}`
    );
    return true;
  } finally {
    advancing = false;
  }
}

async function tick() {
  timer = null;
  const q = active;
  if (!q || stopped || advancing) {
    if (q && !stopped) scheduleNext();
    return;
  }

  const track = q.tracks[q.index];
  if (!track) {
    clearJellyfinCastQueue('empty');
    return;
  }

  const st = await fetchHaState(q.entityId);
  if (!st) {
    scheduleNext();
    return;
  }

  const haDur = Number(st.attributes?.media_duration || 0);
  const durationSec =
    haDur > 5 ? haDur : track.durationSec && track.durationSec > 5 ? track.durationSec : null;
  const position = estimatedHaPosition(st);
  if (position > 0) q.lastPos = position;

  const result = decideJellyfinCastTick({
    state: st.state,
    position: q.lastPos,
    durationSec,
    contentId: st.attributes?.media_content_id ? String(st.attributes.media_content_id) : null,
    currentItemId: track.itemId,
    seenPlaying: q.seenPlaying,
    idleTicks: q.idleTicks,
    wasNearEnd: q.wasNearEnd,
    hasNext: q.index + 1 < q.tracks.length,
    trackAgeMs: Date.now() - q.startedAt,
  });

  q.seenPlaying = result.seenPlaying;
  q.idleTicks = result.idleTicks;
  q.wasNearEnd = result.wasNearEnd;
  if (result.lastPos > q.lastPos) q.lastPos = result.lastPos;

  if (result.decision.action === 'advance') {
    const ok = await advanceTo(q.index + 1);
    if (!ok) {
      clearJellyfinCastQueue('advance_failed');
      return;
    }
    scheduleNext(3_000);
    return;
  }

  if (result.decision.action === 'stop') {
    clearJellyfinCastQueue(result.decision.reason);
    return;
  }

  scheduleNext();
}

export function getActiveJellyfinCastQueue(): JellyfinCastPlaylistDto | null {
  if (!active) return null;
  return {
    entityId: active.entityId,
    index: active.index,
    trackCount: active.tracks.length,
    albumTitle: active.albumTitle,
    tracks: active.tracks.map((t) => ({
      itemId: t.itemId,
      title: t.title,
      artist: t.artist,
      durationSec: t.durationSec,
    })),
  };
}

export async function skipJellyfinCastQueue(index: number): Promise<{
  ok: boolean;
  error?: string;
  queue: JellyfinCastPlaylistDto | null;
}> {
  const q = active;
  if (!q) return { ok: false, error: 'no_queue', queue: null };
  if (!Number.isFinite(index) || index < 0 || index >= q.tracks.length) {
    return { ok: false, error: 'invalid_index', queue: getActiveJellyfinCastQueue() };
  }
  if (index === q.index) return { ok: true, queue: getActiveJellyfinCastQueue() };
  const ok = await advanceTo(index);
  if (!ok) return { ok: false, error: 'play_failed', queue: getActiveJellyfinCastQueue() };
  scheduleNext(3_000);
  return { ok: true, queue: getActiveJellyfinCastQueue() };
}

export async function registerJellyfinCastQueue(input: {
  entityId: string;
  tracks: JellyfinCastTrack[];
  startIndex?: number;
  albumTitle?: string | null;
}): Promise<{ ok: boolean; error?: string; status?: number; index: number }> {
  const tracks = input.tracks.filter((t) => t.itemId);
  if (!tracks.length) return { ok: false, error: 'no_tracks', index: 0 };
  const start = Math.max(0, Math.min(input.startIndex || 0, tracks.length - 1));
  const albumTitle =
    (input.albumTitle || '').trim() ||
    null;

  active = {
    entityId: input.entityId,
    tracks,
    index: start,
    albumTitle,
    seenPlaying: false,
    idleTicks: 0,
    lastPos: 0,
    wasNearEnd: false,
    startedAt: Date.now(),
  };
  stopped = false;

  const played = await advanceTo(start);
  if (!played) {
    active = null;
    return { ok: false, error: 'play_media_failed', status: 502, index: start };
  }
  scheduleNext(3_000);
  return { ok: true, index: start };
}

export function clearJellyfinCastQueue(reason = 'clear') {
  if (active) {
    console.log(
      `[jellyfin-cast] queue cleared (${reason}) after track ${active.index + 1}/${active.tracks.length}`
    );
  }
  active = null;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

export function startJellyfinCastQueueSync() {
  stopped = false;
  if (active) scheduleNext(2_000);
}

export function stopJellyfinCastQueueSync() {
  stopped = true;
  clearJellyfinCastQueue('shutdown');
}
