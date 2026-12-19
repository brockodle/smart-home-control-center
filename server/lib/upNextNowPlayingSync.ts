/**
 * Live sync: when a cast/TV Now Playing session matches an Up Next TV title,
 * write manual progress so the queue reflects the episode currently on screen.
 */
import { config } from '../config.js';
import {
  parseSeasonEpisode,
  resolveNowPlayingMeta,
  resolveNextTmdbEpisode,
  titleSimilarity,
} from './nowPlayingMeta.js';
import {
  matchUpNextItemFromNowPlaying,
  shouldApplyNowPlayingProgress,
} from './upNextNowPlayingMatch.js';
import { listUpNextItems, setUpNextProgress } from '../routes/upNext.js';
import {
  assumeNextEpisodeAfterGap,
  isNearEndPlayback,
  nativeContentFingerprint,
  nextEpisodeSlot,
  seriesSessionKey,
  type NativePlaybackSession,
} from './nativeEpisodePin.js';
import {
  noteNativeAppPresence,
  noteNoNowPlaying,
  getNativeAppPresenceGeneration,
} from './nativeAppPresence.js';
import {
  clearBingeAssumption,
  clearBingeDismissalsForEntity,
  loadBingeAssumption,
  setBingeAssumption,
  type BingeAssumptionKind,
} from './bingeAssumption.js';
import { recordWatch, seriesActorUsername, readHistoryStore, normalizeAppKey } from './nowPlayingHistory.js';
import { getPreferredEntity } from './nowPlayingPreferences.js';
import { enrichHaEntitiesWithAdbApps } from '../android-tv/androidTvForegroundApp.js';
import {
  enrichHaEntitiesWithRokuApps,
  ecpPlayerIsIdle,
  isGenericRokuShellApp,
} from '../roku/rokuActiveAppEnrichment.js';
import { enrichHaEntitiesWithJellyfinSessions } from './jellyfinHaEnrichment.js';
import { castCorrectionKey, getOverride, hasNativeSessionOverride } from './nowPlayingCorrections.js';
import {
  fetchHaPlayerStates,
  haAttrNum,
  haAttrText as attrText,
  pickHaNowPlaying,
  readHaMediaAllowlist,
  type HaPlayerState,
} from './haMediaPlayers.js';

const ACTIVE_MS = 12_000;
const IDLE_MS = 45_000;

function attrNum(v: unknown): number | null {
  return haAttrNum(v, { floor: true });
}

let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;
let stopped = false;
let lastAppliedKey = '';
let playbackSession: NativePlaybackSession | null = null;

function log(...args: unknown[]) {
  console.log('[up-next-np-sync]', ...args);
}

function isCandidate(st: HaPlayerState): boolean {
  const id = st.entity_id;
  if (!id.startsWith('media_player.') && !id.startsWith('jellyfin:') && !id.startsWith('home_cinema:')) {
    return false;
  }
  if (st.state === 'unavailable' || st.state === 'unknown' || st.state === 'off') return false;
  if (st.state === 'idle' || st.state === 'standby') return false;
  const a = st.attributes || {};
  const title = attrText(a.media_title) || attrText(a.media_series_title);
  const app = attrText(a.app_name) || attrText(a.app_id) || attrText(a.source);
  if (!(title || app)) return false;
  return st.state === 'playing' || st.state === 'paused' || st.state === 'on';
}

function pickNowPlaying(states: HaPlayerState[], allowlist: string[]): HaPlayerState | null {
  return pickHaNowPlaying(states, allowlist, isCandidate, 'up-next');
}

async function fetchHaStates(): Promise<HaPlayerState[]> {
  return fetchHaPlayerStates(async (states) => {
    await enrichHaEntitiesWithAdbApps(states);
    await enrichHaEntitiesWithRokuApps(states);
    await enrichHaEntitiesWithJellyfinSessions(states);
    try {
      const { refreshHomeCinemaNowPlaying } = await import('./homeCinemaNowPlaying.js');
      const cinema = await refreshHomeCinemaNowPlaying();
      if (cinema) {
        const row = {
          entity_id: cinema.entity_id,
          state: cinema.state,
          attributes: cinema.attributes,
        };
        const idx = states.findIndex((e) => e.entity_id.startsWith('home_cinema:'));
        if (idx >= 0) states[idx] = row;
        else states.push(row);
      }
    } catch {
      /* best-effort */
    }
  });
}

function episodeFromAttrs(a: Record<string, unknown>): {
  season: number | null;
  episode: number | null;
} {
  let season = attrNum(a.media_season);
  let episode = attrNum(a.media_episode);
  const blob = `${attrText(a.media_series_title)} ${attrText(a.media_title)}`;
  const parsed = parseSeasonEpisode(blob);
  if (parsed) {
    season = season || parsed.season;
    episode = episode || parsed.episode;
  }
  return { season, episode };
}

let nextEpCache: { key: string; next: { season: number; episode: number } } | null = null;

async function nextEpisodeForShow(
  tmdbId: number | null | undefined,
  season: number,
  episode: number
): Promise<{ season: number; episode: number }> {
  const fallback = nextEpisodeSlot(season, episode);
  if (!(tmdbId && tmdbId > 0)) return fallback;
  const key = `${tmdbId}:${season}:${episode}`;
  if (nextEpCache?.key === key) return nextEpCache.next;
  const resolved = await resolveNextTmdbEpisode(tmdbId, season, episode);
  const next = resolved || fallback;
  nextEpCache = { key, next };
  return next;
}

function writeBingeSuggestion(input: {
  entityId: string;
  appName: string | null;
  presenceGeneration: number;
  seriesKey: string;
  seriesTitle: string;
  season: number;
  episode: number;
  tmdbId: number | null;
  castTitle: string | null;
  castSeriesTitle: string | null;
  contentType: string | null;
  kind: BingeAssumptionKind;
}): void {
  const existing = loadBingeAssumption();
  const sameSuggest =
    existing &&
    existing.entityId === input.entityId &&
    existing.seasonNumber === input.season &&
    existing.episodeNumber === input.episode &&
    existing.presenceGeneration === input.presenceGeneration;
  if (sameSuggest) return;

  const items = listUpNextItems();
  const hit = matchUpNextItemFromNowPlaying(items, {
    seriesTitle: input.seriesTitle || input.seriesKey || null,
    title: input.seriesTitle || null,
    tmdbId: input.tmdbId,
    type: 'tv',
    seasonNumber: input.season,
    episodeNumber: input.episode,
    confident: true,
  });
  setBingeAssumption({
    entityId: input.entityId,
    seriesKey: input.seriesKey,
    seriesTitle: input.seriesTitle || hit?.title || 'Show',
    appName: input.appName,
    seasonNumber: input.season,
    episodeNumber: input.episode,
    upNextItemId: hit?.id ?? null,
    presenceGeneration: input.presenceGeneration,
    tmdbId: input.tmdbId || hit?.tmdbId || null,
    castTitle: input.castTitle,
    castSeriesTitle: input.castSeriesTitle,
    castContentType: input.contentType,
    kind: input.kind,
  });
}

/** Drop a stale “next episode?” banner once Now Playing already knows a different S/E.
 *  Keep only same-episode confirm or the immediate next-slot suggestion (near-end). */
function clearStaleBingeIfKnownEpisode(input: {
  entityId: string;
  season: number;
  episode: number;
}): void {
  const existing = loadBingeAssumption();
  if (!existing || existing.entityId !== input.entityId) return;
  if (
    existing.seasonNumber === input.season &&
    existing.episodeNumber === input.episode
  ) {
    return;
  }
  const next = nextEpisodeSlot(input.season, input.episode);
  if (
    existing.seasonNumber === next.season &&
    existing.episodeNumber === next.episode
  ) {
    return;
  }
  clearBingeAssumption();
}

function overrideForNativeApp(entityId: string, appName: string | null) {
  const presenceGeneration = getNativeAppPresenceGeneration(entityId);
  const key = castCorrectionKey({
    appName,
    presenceGeneration,
  });
  return {
    presenceGeneration,
    override: getOverride(key),
    hasOverride: hasNativeSessionOverride({
      appName,
      presenceGeneration,
    }),
  };
}

export async function runUpNextNowPlayingSyncTick(): Promise<{
  synced: boolean;
  reason?: string;
}> {
  if (!config.ha.token) return { synced: false, reason: 'ha_unconfigured' };

  const states = await fetchHaStates();
  const np = pickNowPlaying(states, readHaMediaAllowlist());
  if (!np) {
    const held = playbackSession;
    const open = held
      ? states.find((s) => s.entity_id === held.entityId) || null
      : null;
    const openApp =
      (open &&
        (attrText(open.attributes?.app_name) ||
          attrText(open.attributes?.app_id) ||
          attrText(open.attributes?.source))) ||
      held?.appName ||
      '';
    const channelOpen = Boolean(openApp && !isGenericRokuShellApp(openApp));
    const sticky = held
      ? hasNativeSessionOverride({
          appName: openApp || held.appName,
          presenceGeneration: held.presenceGeneration ?? getNativeAppPresenceGeneration(held.entityId),
        })
      : false;
    if (held && channelOpen && sticky) {
      if (playbackSession && playbackSession.lostAt == null) {
        playbackSession = { ...playbackSession, lostAt: Date.now() };
      }
      return { synced: false, reason: 'override_hold' };
    }
    noteNoNowPlaying();
    if (playbackSession && playbackSession.lostAt == null) {
      playbackSession = { ...playbackSession, lostAt: Date.now() };
    }
    // Keep lastAppliedKey across brief gaps so binge resume can advance.
    return { synced: false, reason: 'no_now_playing' };
  }

  const a = np.attributes || {};
  const seriesTitle = attrText(a.media_series_title);
  const title = attrText(a.media_title);
  const appName = attrText(a.app_name) || attrText(a.app_id) || null;
  const contentId = attrText(a.media_content_id);
  const contentType = attrText(a.media_content_type) || null;
  const position = attrNum(a.media_position);
  let duration = attrNum(a.media_duration);
  const hcEnding = a.hc_ending === true;
  const hcRemaining = attrNum(a.hc_remaining_sec);
  if (np.entity_id.startsWith('home_cinema:') && hcRemaining != null && position != null) {
    duration = position + hcRemaining;
  }
  const seriesKey = seriesSessionKey(seriesTitle, title);
  const ecpPlayerState = attrText(a.ecp_player_state);
  const stickyLookup = overrideForNativeApp(np.entity_id, appName);

  const presence = noteNativeAppPresence({
    entityId: np.entity_id,
    appName,
    present: true,
  });
  if (presence.bumped) {
    try {
      clearBingeAssumption();
      clearBingeDismissalsForEntity(np.entity_id);
    } catch {
      /* ignore */
    }
  }

  // Up Next launch: auto-apply identity within 5 minutes (no client required).
  try {
    const { maybeAutoApplyLaunchExpectation } = await import('./applyLaunchExpectation.js');
    await maybeAutoApplyLaunchExpectation({
      entityId: np.entity_id,
      appName,
      title: title || seriesTitle || null,
      seriesTitle: seriesTitle || null,
      contentType,
      state: np.state,
    });
  } catch {
    /* ignore — sync continues */
  }

  try {
    const { maybeTheaterModeFromNowPlaying } = await import('./theaterMode.js');
    await maybeTheaterModeFromNowPlaying(np);
  } catch {
    /* ignore */
  }

  try {
    const { maybeThemedAmbientFromNowPlaying } = await import('./ambientLighting.js');
    void maybeThemedAmbientFromNowPlaying(np).catch(() => undefined);
  } catch {
    /* ignore */
  }

  const overrideEarly = stickyLookup.override || getOverride(
    castCorrectionKey({
      appName,
      title: title || null,
      seriesTitle: seriesTitle || null,
      contentType,
      presenceGeneration: presence.generation,
    })
  );
  const sessionTmdb = playbackSession?.tmdbId || overrideEarly?.tmdbId || null;
  const sessionSeriesTitle =
    playbackSession?.seriesTitle || overrideEarly?.title || seriesTitle || null;

  if (ecpPlayerState && ecpPlayerIsIdle(ecpPlayerState) && (overrideEarly || stickyLookup.hasOverride)) {
    if (playbackSession && playbackSession.lostAt == null) {
      playbackSession = { ...playbackSession, lostAt: Date.now() };
    }
    if (playbackSession && playbackSession.season && playbackSession.episode) {
      const next = await nextEpisodeForShow(
        playbackSession.tmdbId || sessionTmdb,
        playbackSession.season,
        playbackSession.episode
      );
      writeBingeSuggestion({
        entityId: np.entity_id,
        appName,
        presenceGeneration: presence.generation,
        seriesKey: playbackSession.seriesKey || seriesKey,
        seriesTitle: playbackSession.seriesTitle || sessionSeriesTitle || 'Show',
        season: next.season,
        episode: next.episode,
        tmdbId: playbackSession.tmdbId || sessionTmdb,
        castTitle: title || null,
        castSeriesTitle: seriesTitle || sessionSeriesTitle,
        contentType,
        kind: 'gap',
      });
    }
    return { synced: false, reason: 'ecp_player_idle' };
  }

  if (!seriesTitle && !title && !overrideEarly) {
    if (playbackSession && playbackSession.lostAt == null) {
      playbackSession = { ...playbackSession, lostAt: Date.now() };
    }
    return { synced: false, reason: 'no_title' };
  }

  const fromAttrs = episodeFromAttrs(a);
  const assumed = assumeNextEpisodeAfterGap({
    session: playbackSession,
    entityId: np.entity_id,
    seriesKey: seriesKey || playbackSession?.seriesKey || sessionSeriesTitle || '',
    appName: (appName || '').toLowerCase(),
    castSeason: fromAttrs.season,
    castEpisode: fromAttrs.episode,
    contentId: contentId || undefined,
    tmdbId: sessionTmdb,
    seriesTitle: sessionSeriesTitle,
  });

  const playheadReset =
    Boolean(
      playbackSession &&
        playbackSession.lostAt == null &&
        position != null &&
        position < 30 &&
        playbackSession.position != null &&
        playbackSession.position > 60 &&
        (playbackSession.nearEnd ||
          (duration != null && playbackSession.position / duration >= 0.85))
    );

  // Soft binge suggestion only — never inject assumed S/E into meta or Up Next until confirm.
  if (
    ((assumed?.assumed && !fromAttrs.season && !fromAttrs.episode) || playheadReset) &&
    (overrideEarly || playbackSession)
  ) {
    try {
      const from = assumed?.assumed
        ? { season: assumed.season, episode: assumed.episode }
        : playbackSession
          ? await nextEpisodeForShow(
              sessionTmdb,
              playbackSession.season,
              playbackSession.episode
            )
          : null;
      if (from) {
        writeBingeSuggestion({
          entityId: np.entity_id,
          appName,
          presenceGeneration: presence.generation,
          seriesKey: seriesKey || playbackSession?.seriesKey || '',
          seriesTitle: sessionSeriesTitle || seriesTitle || title || 'Show',
          season: from.season,
          episode: from.episode,
          tmdbId: sessionTmdb,
          castTitle: title || null,
          castSeriesTitle: seriesTitle || sessionSeriesTitle,
          contentType,
          kind: 'gap',
        });
      }
    } catch {
      /* ignore */
    }
  }

  const meta = await resolveNowPlayingMeta({
    title: title || null,
    seriesTitle: seriesTitle || null,
    season: fromAttrs.season,
    episode: fromAttrs.episode,
    contentType,
    appName,
    mediaContentId: contentId || null,
    entityId: np.entity_id,
    presenceGeneration: presence.generation,
  });

  const season =
    (meta.seasonNumber && meta.seasonNumber > 0 ? meta.seasonNumber : null) ||
    fromAttrs.season ||
    (overrideEarly?.seasonNumber && overrideEarly.seasonNumber > 0
      ? overrideEarly.seasonNumber
      : null);
  const episode =
    (meta.episodeNumber && meta.episodeNumber > 0 ? meta.episodeNumber : null) ||
    fromAttrs.episode ||
    (overrideEarly?.episodeNumber && overrideEarly.episodeNumber > 0
      ? overrideEarly.episodeNumber
      : null);

  if (!(season && episode)) {
    if (playbackSession && playbackSession.lostAt == null) {
      playbackSession = { ...playbackSession, lostAt: Date.now() };
    }
    return { synced: false, reason: 'no_episode' };
  }

  const playheadDuration =
    duration ||
    (typeof meta.runtimeSec === 'number' && meta.runtimeSec > 0 ? meta.runtimeSec : null);
  const nearEnd =
    hcEnding ||
    (hcRemaining != null && hcRemaining <= 120) ||
    isNearEndPlayback(position, playheadDuration);
  const prevSession = playbackSession;
  playbackSession = {
    entityId: np.entity_id,
    seriesKey: seriesKey || sessionSeriesTitle || playbackSession?.seriesKey || '',
    appName: (appName || '').toLowerCase(),
    season,
    episode,
    contentId: contentId || '',
    fingerprint: nativeContentFingerprint({
      title,
      seriesTitle: seriesTitle || sessionSeriesTitle,
      season,
      episode,
      mediaContentId: contentId,
      presenceGeneration: presence.generation,
    }),
    nearEnd:
      nearEnd ||
      Boolean(
        prevSession &&
          prevSession.season === season &&
          prevSession.episode === episode &&
          prevSession.nearEnd
      ),
    lastSeenAt: Date.now(),
    lostAt: null,
    presenceGeneration: presence.generation,
    tmdbId: meta.tmdbId || sessionTmdb,
    seriesTitle: meta.title || sessionSeriesTitle || undefined,
    position,
  };

  // Already on a known episode (e.g. S28E02) — don't keep offering a stale next guess.
  clearStaleBingeIfKnownEpisode({ entityId: np.entity_id, season, episode });

  if (
    nearEnd &&
    meta.matched &&
    meta.confident !== false &&
    meta.type === 'tv' &&
    (meta.tmdbId || sessionTmdb) &&
    duration &&
    position != null
  ) {
    try {
      const next = await nextEpisodeForShow(meta.tmdbId || sessionTmdb, season, episode);
      if (next.season !== season || next.episode !== episode) {
        writeBingeSuggestion({
          entityId: np.entity_id,
          appName,
          presenceGeneration: presence.generation,
          seriesKey: playbackSession.seriesKey,
          seriesTitle: playbackSession.seriesTitle || meta.title || 'Show',
          season: next.season,
          episode: next.episode,
          tmdbId: meta.tmdbId || sessionTmdb,
          castTitle: title || null,
          castSeriesTitle: seriesTitle || meta.title || null,
          contentType,
          kind: 'near_end',
        });
      }
    } catch {
      /* ignore */
    }
  }

  // Movies / YouTube / audiobooks never write TV progress.
  if (meta.matched && meta.type && meta.type !== 'tv') {
    return { synced: false, reason: meta.type === 'movie' ? 'movie' : 'non_tv' };
  }

  const items = listUpNextItems();
  const hit = matchUpNextItemFromNowPlaying(items, {
    seriesTitle: seriesTitle || meta.title || null,
    title: title || null,
    tmdbId: meta.tmdbId ?? null,
    type: 'tv',
    seasonNumber: season,
    episodeNumber: episode,
    confident: meta.confident,
  });

  if (!hit) {
    // Soft title probe for logging only
    const probe = (seriesTitle || title).trim();
    const soft = items.filter(
      (i) =>
        !i.watched &&
        i.type === 'tv' &&
        titleSimilarity(probe, i.title) >= 70
    );
    if (soft.length) {
      return { synced: false, reason: 'ambiguous_or_low_confidence' };
    }
    return { synced: false, reason: 'no_match' };
  }

  if (!shouldApplyNowPlayingProgress(hit.progress, season, episode)) {
    return { synced: false, reason: 'not_ahead' };
  }

  // Per-user pin: don't advance a series actor's queue from a device they didn't prefer.
  try {
    const hist = readHistoryStore();
    const actor =
      (meta.tmdbId && seriesActorUsername(hist, meta.tmdbId)) ||
      (hit.tmdbId && seriesActorUsername(hist, hit.tmdbId)) ||
      null;
    if (actor) {
      const pref = getPreferredEntity(actor);
      if (pref && pref !== np.entity_id) {
        return { synced: false, reason: 'actor_prefers_other_device' };
      }
    }
  } catch {
    /* ignore gate errors */
  }

  const key = `${hit.id}:${season}:${episode}`;
  if (key === lastAppliedKey) {
    return { synced: false, reason: 'already_applied' };
  }

  const saved = setUpNextProgress(hit.id, { seasonNumber: season, episodeNumber: episode });
  if (!saved) return { synced: false, reason: 'write_failed' };

  // Attribute binge watch to series actor when known; record completed prior ep if near-end flipped.
  try {
    const store = readHistoryStore();
    const actor =
      (meta.tmdbId && seriesActorUsername(store, meta.tmdbId)) ||
      (hit.tmdbId && seriesActorUsername(store, hit.tmdbId)) ||
      null;
    const tmdbId = meta.tmdbId || hit.tmdbId;
    if (actor && tmdbId) {
      if (
        prevSession &&
        prevSession.nearEnd &&
        prevSession.season &&
        prevSession.episode &&
        (prevSession.season !== season || prevSession.episode !== episode)
      ) {
        recordWatch(actor, {
          tmdbId,
          type: 'tv',
          title: hit.title,
          seasonNumber: prevSession.season,
          episodeNumber: prevSession.episode,
          entityId: np.entity_id,
          appKey: normalizeAppKey(appName) || undefined,
          source: 'sync',
        });
      }
      recordWatch(actor, {
        tmdbId,
        type: 'tv',
        title: hit.title,
        seasonNumber: season,
        episodeNumber: episode,
        entityId: np.entity_id,
        appKey: normalizeAppKey(appName) || undefined,
        source: 'sync',
      });
    }
  } catch {
    /* history best-effort */
  }

  lastAppliedKey = key;
  log(
    `synced "${hit.title}" → S${season}E${episode} from ${np.entity_id}` +
      (attrText(a.app_name) ? ` (${attrText(a.app_name)})` : '')
  );
  return { synced: true };
}

function schedule(ms: number) {
  if (stopped) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    void tick();
  }, ms);
  timer.unref?.();
}

async function tick() {
  if (stopped || running) {
    schedule(ACTIVE_MS);
    return;
  }
  running = true;
  let next = IDLE_MS;
  try {
    const result = await runUpNextNowPlayingSyncTick();
    // Poll faster while something is casting so episode flips sync quickly.
    next =
      result.reason === 'no_now_playing' || result.reason === 'ha_unconfigured'
        ? IDLE_MS
        : ACTIVE_MS;
  } catch (err) {
    log('tick error', err instanceof Error ? err.message : err);
    next = IDLE_MS;
  } finally {
    running = false;
    schedule(next);
  }
}

export function startUpNextNowPlayingSync() {
  stopped = false;
  log(`started (active ${ACTIVE_MS}ms / idle ${IDLE_MS}ms)`);
  schedule(8_000);
}

export function stopUpNextNowPlayingSync() {
  stopped = true;
  if (timer) clearTimeout(timer);
  timer = null;
}
