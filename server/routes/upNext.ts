import { Router } from 'express';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, UP_NEXT_PATH, config } from '../config.js';
import { atomicWriteFile } from '../lib/atomicWrite.js';
import { publishLocalChange } from '../lib/dataSync.js';
import { proxyMediaUrl } from '../lib/mediaUrl.js';
import {
  mapTmdbEpisodes,
  mapTmdbSeasons,
  tmdbConfigured,
  tmdbHeaders,
  tmdbUrl,
} from '../lib/tmdbClient.js';
import {
  buildNextAirInfo,
  fetchTmdbNewEpisodeCandidate,
  fetchMovieStreaming,
  fetchTvNextAir,
  isComingSoonSchedule,
  mapProviders,
  metaCache,
  nextAirCache,
  pickDigitalRelease,
  pickLogo,
  providerCache,
  regionHasFlatrate,
  resolveItemSchedule,
  streamingCache,
  withFriendlyNextAirLabel,
  withFriendlyStreamingLabel,
  type DatePrecision,
  type NextAirInfo,
  type ProvidersPayload,
  type ScheduleInfo,
  type StreamingInfo,
  type TitleMeta,
  type TmdbReleaseGroup,
} from '../lib/upNextTmdb.js';
import { getTvdbToken } from '../lib/tvdbAuth.js';
import {
  attachJellyfinEpisodeId,
  jellyfinFocusForLibraryItem,
  lookupJellyfinByProviders,
} from '../lib/jellyfinItems.js';
import {
  resolveUpNextFocus,
  type UpNextFocus,
} from '../lib/upNextFocus.js';
import {
  getUpNextRevision,
  notifyUpNextChanged,
  subscribeUpNext,
} from '../lib/upNextSync.js';
import {
  clearLaunchExpectation,
  expectationAppliesToEntity,
  loadLaunchExpectation,
} from '../lib/upNextLaunchExpectation.js';
import {
  applyLaunchExpectationOverride,
  maybeAutoApplyLaunchExpectation,
} from '../lib/applyLaunchExpectation.js';
import {
  applyBingeAssumptionOverride,
} from '../lib/applyBingeAssumption.js';
import { shouldReopenDoneTvForComingSoon } from '../lib/upNextDoneReopen.js';
import { isIsoDateTodayPacific } from '../lib/pacificDate.js';
import {
  clearBingeAssumption,
  loadBingeAssumption,
  recordBingeDismissal,
} from '../lib/bingeAssumption.js';

export const upNextRouter = Router();

export type UpNextProgress = {
  seasonNumber: number;
  episodeNumber: number;
};

export type UpNextItem = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  tmdbId?: number | null;
  tvdbId?: number | null;
  /** Lower number = higher priority (1-based display order). */
  priority: number;
  watched: boolean;
  /**
   * When true, keep in Up Next even if the next season/release is 6+ months out.
   * Used when the user is catching up on older seasons.
   */
  forceQueue?: boolean;
  /**
   * When true, keep in Coming Soon even without a future schedule date
   * (e.g. unreleased titles with no known date yet).
   */
  forceComingSoon?: boolean;
  /**
   * Cached from schedule enrichment — Coming Soon vs Up Next share the same
   * JSON file but must use independent priority sequences.
   */
  scheduleComingSoon?: boolean;
  /** Manual TV progress when Jellyfin / TMDB cannot infer the next episode. */
  progress?: UpNextProgress | null;
  /** Last successful Play-on from Up Next (provider + S/E). */
  lastPlay?: {
    provider?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    at: string;
  } | null;
  createdAt: string;
  completedAt?: string | null;
};

type Store = { items: UpNextItem[] };

function ensureStore(): Store {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UP_NEXT_PATH)) {
    const empty: Store = { items: [] };
    fs.writeFileSync(UP_NEXT_PATH, JSON.stringify(empty, null, 2));
    return empty;
  }
  const store = JSON.parse(fs.readFileSync(UP_NEXT_PATH, 'utf8')) as Store;
  return normalizePriorities(store);
}

/** Assign contiguous priorities within each media type (TV and movies are independent). */
function normalizePriorities(store: Store): Store {
  const sortGroup = (items: UpNextItem[]) =>
    [...items].sort((a, b) => {
      const pa = typeof a.priority === 'number' ? a.priority : Number.MAX_SAFE_INTEGER;
      const pb = typeof b.priority === 'number' ? b.priority : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });

  const renumberTypeLocal = (items: UpNextItem[]) => {
    const tv = sortGroup(items.filter((i) => i.type === 'tv')).map((item, idx) => ({
      ...item,
      priority: idx + 1,
    }));
    const movies = sortGroup(items.filter((i) => i.type === 'movie')).map((item, idx) => ({
      ...item,
      priority: idx + 1,
    }));
    const byId = new Map([...tv, ...movies].map((i) => [i.id, i]));
    return items.map((i) => byId.get(i.id) || i);
  };

  /** Up Next active queue vs Coming Soon — never share one 1…N sequence. */
  const isComingBucket = (item: UpNextItem) => {
    if (item.forceQueue) return false;
    if (item.forceComingSoon) return true;
    return Boolean(item.scheduleComingSoon);
  };

  const renumberUnwatched = (items: UpNextItem[]) => {
    const queue = renumberTypeLocal(items.filter((i) => !isComingBucket(i)));
    const coming = renumberTypeLocal(items.filter((i) => isComingBucket(i)));
    return [...queue, ...coming];
  };

  const active = renumberUnwatched(store.items.filter((i) => !i.watched));
  const completed = renumberTypeLocal(store.items.filter((i) => i.watched));
  return { items: [...active, ...completed] };
}

function isComingBucketItem(item: UpNextItem): boolean {
  if (item.forceQueue) return false;
  if (item.forceComingSoon) return true;
  return Boolean(item.scheduleComingSoon);
}

/** Reorder one type's active Up Next queue; Coming Soon / other types untouched. */
function applyTypeOrder(store: Store, type: 'movie' | 'tv', orderedIds: string[]): Store {
  const byId = new Map(store.items.map((i) => [i.id, i]));
  const ofType: UpNextItem[] = [];
  for (const id of orderedIds) {
    const item = byId.get(id);
    if (item && !item.watched && item.type === type && !isComingBucketItem(item)) {
      ofType.push(item);
      byId.delete(id);
    }
  }
  for (const item of store.items) {
    if (
      !item.watched &&
      item.type === type &&
      !isComingBucketItem(item) &&
      byId.has(item.id)
    ) {
      ofType.push(item);
      byId.delete(item.id);
    }
  }
  const renumbered = ofType.map((item, idx) => ({ ...item, priority: idx + 1 }));
  const byNew = new Map(renumbered.map((i) => [i.id, i]));
  return {
    items: store.items.map((i) => byNew.get(i.id) || i),
  };
}

function saveStore(store: Store) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(UP_NEXT_PATH, JSON.stringify(normalizePriorities(store), null, 2));
  const revision = notifyUpNextChanged();
  publishLocalChange('up-next', revision);
}

/** Read-only snapshot for background sync jobs. */
export function listUpNextItems(): UpNextItem[] {
  return ensureStore().items.map((i) => ({ ...i }));
}

/** Create an active Up Next item at the top of its type queue (My List promote, etc.). */
export function createUpNextItem(input: {
  type: 'movie' | 'tv';
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  tmdbId?: number | null;
  tvdbId?: number | null;
}): UpNextItem {
  const store = ensureStore();
  const item: UpNextItem = {
    id: randomUUID(),
    type: input.type === 'tv' ? 'tv' : 'movie',
    title: String(input.title),
    year: input.year ?? null,
    overview: input.overview ? String(input.overview).trim() : '',
    posterUrl: input.posterUrl || null,
    tmdbId: input.tmdbId ?? null,
    tvdbId: input.tvdbId ?? null,
    priority: 0,
    watched: false,
    scheduleComingSoon: false,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  store.items = [item, ...store.items];
  saveStore(store);
  return ensureStore().items.find((i) => i.id === item.id)!;
}

/** Set manual TV progress for an item (Now Playing → Up Next sync). */
export function setUpNextProgress(
  id: string,
  progress: UpNextProgress
): UpNextItem | null {
  const store = ensureStore();
  const item = store.items.find((i) => i.id === id);
  if (!item || item.type !== 'tv') return null;
  const seasonNumber = Math.floor(Number(progress.seasonNumber));
  const episodeNumber = Math.floor(Number(progress.episodeNumber));
  if (!(seasonNumber > 0 && episodeNumber > 0)) return null;
  if (
    item.progress &&
    item.progress.seasonNumber === seasonNumber &&
    item.progress.episodeNumber === episodeNumber
  ) {
    return { ...item };
  }
  item.progress = { seasonNumber, episodeNumber };
  saveStore(store);
  return ensureStore().items.find((i) => i.id === id) || null;
}

/** Record last Play-on from Up Next for focus priority. */
export function setUpNextLastPlay(
  id: string,
  lastPlay: {
    provider?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
  }
): UpNextItem | null {
  const store = ensureStore();
  const item = store.items.find((i) => i.id === id);
  if (!item) return null;
  item.lastPlay = {
    provider: lastPlay.provider || null,
    seasonNumber: lastPlay.seasonNumber ?? null,
    episodeNumber: lastPlay.episodeNumber ?? null,
    at: new Date().toISOString(),
  };
  saveStore(store);
  return ensureStore().items.find((i) => i.id === id) || null;
}


/** Live change feed — clients re-fetch GET / on each revision (stateless). */
upNextRouter.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (rev: number) => {
    res.write(`event: up-next\ndata: ${JSON.stringify({ revision: rev })}\n\n`);
  };

  send(getUpNextRevision());
  const unsubscribe = subscribeUpNext(send);
  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 25000);

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

/** Recent Up Next → TV launch; used to ask “is this that show?” on Now Playing. */
upNextRouter.get('/launch-expectation', async (req, res) => {
  const expectation = loadLaunchExpectation();
  if (!expectation) {
    res.json({ expectation: null });
    return;
  }
  const entityId = typeof req.query.entityId === 'string' ? req.query.entityId : '';
  const appName = typeof req.query.appName === 'string' ? req.query.appName : null;
  const title = typeof req.query.title === 'string' ? req.query.title : null;
  const seriesTitle = typeof req.query.seriesTitle === 'string' ? req.query.seriesTitle : null;
  const contentType = typeof req.query.contentType === 'string' ? req.query.contentType : null;
  const state = typeof req.query.state === 'string' ? req.query.state : null;

  if (entityId && !expectationAppliesToEntity(expectation, entityId, appName)) {
    res.json({ expectation: null, mismatchedDevice: true });
    return;
  }

  // Within 5 minutes + matching device + non-empty cast title → bind without Yes tap.
  if (entityId) {
    const applied = await maybeAutoApplyLaunchExpectation({
      entityId,
      appName,
      title,
      seriesTitle,
      contentType,
      state,
    });
    if (applied) {
      res.json({
        expectation: null,
        autoApplied: true,
        meta: applied.meta,
        upNext: applied.upNext,
      });
      return;
    }
  }

  res.json({ expectation });
});

upNextRouter.post('/launch-expectation/dismiss', (_req, res) => {
  clearLaunchExpectation();
  res.json({ ok: true });
});

upNextRouter.get('/binge-assumption', (_req, res) => {
  res.json({ assumption: loadBingeAssumption() });
});

upNextRouter.post('/binge-assumption/confirm', async (req, res) => {
  const assumption = loadBingeAssumption();
  if (!assumption) {
    res.json({ ok: true, assumption: null, meta: null });
    return;
  }
  try {
    const result = await applyBingeAssumptionOverride({
      assumption,
      username: req.user?.username || null,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

upNextRouter.post('/binge-assumption/dismiss', (_req, res) => {
  const assumption = loadBingeAssumption();
  // Remember the “No” so the sync tick does not recreate the same banner immediately.
  // Do not clear sticky Now Playing identity — declining a next-episode guess is not a reset.
  if (assumption) {
    try {
      recordBingeDismissal(assumption);
    } catch {
      /* ignore */
    }
  }
  clearBingeAssumption();
  res.json({ ok: true });
});

/** Focus labels for active queue items (after fast GET / list). */
upNextRouter.get('/focus', async (_req, res) => {
  const revision = getUpNextRevision();
  try {
    await ensureFocusEnriched(revision);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  if (!listCache || listCache.revision !== revision) {
    res.status(503).json({ error: 'focus_unavailable' });
    return;
  }
  const focuses: Record<string, UpNextFocus | null> = {};
  for (const item of listCache.payload.active) {
    focuses[item.id] = item.focus ?? null;
  }
  res.json({ revision, focuses });
});

/** Confirm pending Up Next launch as the current cast session (sets override + Up Next sync). */
upNextRouter.post('/launch-expectation/confirm', async (req, res) => {
  const expectation = loadLaunchExpectation();
  if (!expectation) {
    res.status(404).json({ error: 'no_expectation' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const entityId = typeof body.entityId === 'string' ? body.entityId : '';
  const appName = typeof body.appName === 'string' ? body.appName : null;
  try {
    const result = await applyLaunchExpectationOverride({
      expectation,
      entityId,
      appName,
      title: typeof body.title === 'string' ? body.title : null,
      seriesTitle: typeof body.seriesTitle === 'string' ? body.seriesTitle : null,
      contentType: typeof body.contentType === 'string' ? body.contentType : null,
      season: Number(body.season) > 0 ? Math.floor(Number(body.season)) : null,
      episode: Number(body.episode) > 0 ? Math.floor(Number(body.episode)) : null,
      username: req.user?.username || null,
    });
    res.json(result);
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status: number }).status) : 500;
    const message = err instanceof Error ? err.message : String(err);
    res.status(Number.isFinite(status) && status >= 400 ? status : 500).json({ error: message });
  }
});

upNextRouter.get('/:id/providers', async (req, res) => {
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const store = ensureStore();
  const item = store.items.find((i) => i.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!item.tmdbId) {
    res.json({
      region: config.tmdb.watchRegion,
      flatrate: [],
      rent: [],
      buy: [],
      error: 'no_tmdb_id',
    });
    return;
  }

  const cacheKey = `${item.type}:${item.tmdbId}:${config.tmdb.watchRegion}`;
  const hit = providerCache.get(cacheKey);
  if (hit) {
    res.json(hit);
    return;
  }

  try {
    const path =
      item.type === 'tv'
        ? `/tv/${item.tmdbId}/watch/providers`
        : `/movie/${item.tmdbId}/watch/providers`;
    const r = await fetch(tmdbUrl(path), { headers: tmdbHeaders() });
    const data = (await r.json()) as {
      results?: Record<
        string,
        {
          flatrate?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
          rent?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
          buy?: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }>;
        }
      >;
    };
    if (!r.ok) {
      res.status(r.status).json({ error: 'tmdb_providers_failed', detail: data });
      return;
    }
    const region = config.tmdb.watchRegion;
    const block = data.results?.[region] || {};
    const payload: ProvidersPayload = {
      region,
      flatrate: mapProviders(block.flatrate),
      rent: mapProviders(block.rent),
      buy: mapProviders(block.buy),
    };
    providerCache.set(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});


export type EnrichedListItem = UpNextItem & {
  nextDate: string | null;
  nextDateKind: ScheduleInfo['kind'];
  datePrecision?: DatePrecision;
  yearOnly?: number | null;
  /** True when nextDate is the current Pacific calendar day. */
  airsToday?: boolean;
  focus?: UpNextFocus | null;
};

/** Alias for consumers (Home Today, etc.). */
export type UpNextEnrichedListItem = EnrichedListItem;

type UpNextListPayload = {
  active: EnrichedListItem[];
  comingSoon: EnrichedListItem[];
  completed: UpNextItem[];
  revision: number;
  /** True when focus labels are still being filled — client should GET /focus. */
  focusPending?: boolean;
};

const LIST_CACHE_TTL_MS = 60_000;
let listCache: {
  revision: number;
  at: number;
  payload: UpNextListPayload;
  focusReady: boolean;
} | null = null;
let focusJob: Promise<void> | null = null;
let focusJobRevision = 0;

function invalidateUpNextListCache() {
  listCache = null;
  focusJob = null;
  focusJobRevision = 0;
}

subscribeUpNext(() => {
  invalidateUpNextListCache();
});


upNextRouter.get('/:id/seasons', async (req, res) => {
  if (!tmdbConfigured()) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const store = ensureStore();
  const item = store.items.find((i) => i.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (item.type !== 'tv' || !item.tmdbId) {
    res.json({ seasons: [], error: item.type !== 'tv' ? 'not_tv' : 'no_tmdb_id' });
    return;
  }
  try {
    const r = await fetch(tmdbUrl(`/tv/${item.tmdbId}`, { language: 'en-US' }), {
      headers: tmdbHeaders(),
    });
    const data = (await r.json()) as {
      seasons?: Array<{
        season_number?: number;
        name?: string;
        episode_count?: number;
        air_date?: string | null;
      }>;
    };
    if (!r.ok) {
      res.status(r.status).json({ error: 'tmdb_seasons_failed', detail: data });
      return;
    }
    res.json({ seasons: mapTmdbSeasons(data.seasons) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

upNextRouter.get('/:id/seasons/:seasonNumber', async (req, res) => {
  if (!tmdbConfigured()) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const store = ensureStore();
  const item = store.items.find((i) => i.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (item.type !== 'tv' || !item.tmdbId) {
    res.json({ episodes: [], error: item.type !== 'tv' ? 'not_tv' : 'no_tmdb_id' });
    return;
  }
  const seasonNumber = Number(req.params.seasonNumber);
  if (!Number.isFinite(seasonNumber) || seasonNumber < 1) {
    res.status(400).json({ error: 'invalid_season' });
    return;
  }
  try {
    const r = await fetch(
      tmdbUrl(`/tv/${item.tmdbId}/season/${seasonNumber}`, { language: 'en-US' }),
      { headers: tmdbHeaders() }
    );
    const data = (await r.json()) as {
      episodes?: Array<{
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
      }>;
    };
    if (!r.ok) {
      res.status(r.status).json({ error: 'tmdb_episodes_failed', detail: data });
      return;
    }
    res.json({ seasonNumber, episodes: mapTmdbEpisodes(data.episodes) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

upNextRouter.get('/:id/meta', async (req, res) => {
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const store = ensureStore();
  const item = store.items.find((i) => i.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!item.tmdbId) {
    res.json({
      logoUrl: null,
      genres: [],
      overview: item.overview || null,
      nextAir: null,
      streaming: null,
    });
    return;
  }

  const cacheKey = `meta:${item.type}:${item.tmdbId}`;
  const hit = metaCache.get(cacheKey);
  // Skip cache entries minted before overview was included.
  if (hit && hit.overview !== undefined) {
    res.json(hit);
    return;
  }

  try {
    const kind = item.type === 'tv' ? 'tv' : 'movie';
    const append =
      item.type === 'movie' ? 'images,release_dates' : 'images';
    const r = await fetch(
      tmdbUrl(`/${kind}/${item.tmdbId}`, {
        append_to_response: append,
        include_image_language: 'en,null',
      }),
      { headers: tmdbHeaders() }
    );
    const data = (await r.json()) as {
      overview?: string;
      genres?: Array<{ name?: string }>;
      images?: { logos?: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }> };
      next_episode_to_air?: {
        air_date?: string;
        episode_number?: number;
        season_number?: number;
      } | null;
      release_dates?: { results?: TmdbReleaseGroup[] };
    };
    if (!r.ok) {
      res.status(r.status).json({ error: 'tmdb_meta_failed', detail: data });
      return;
    }
    const overview = (data.overview || '').trim() || item.overview || null;
    // Prefer fuller TMDB synopsis over older truncated queue copies.
    if (overview && overview.length > (item.overview || '').length) {
      const live = ensureStore();
      const idx = live.items.findIndex((i) => i.id === item.id);
      if (idx >= 0) {
        live.items[idx] = { ...live.items[idx], overview };
        saveStore(live);
      }
    }
    const nextAir = item.type === 'tv' ? buildNextAirInfo(data.next_episode_to_air) : null;
    let streaming: StreamingInfo | null =
      item.type === 'movie' ? pickDigitalRelease(data.release_dates?.results) : null;
    // If already on a subscription tier in-region, don't show a stale/foreign streaming date.
    if (item.type === 'movie' && item.tmdbId && streaming) {
      if (await regionHasFlatrate('movie', item.tmdbId)) streaming = null;
    }
    if (item.type === 'tv' && item.tmdbId) {
      nextAirCache.set(item.tmdbId, nextAir);
    }
    if (item.type === 'movie' && item.tmdbId) {
      streamingCache.set(item.tmdbId, streaming);
    }
    const payload: TitleMeta = {
      logoUrl: pickLogo(data.images?.logos),
      genres: (data.genres || []).map((g) => g.name || '').filter(Boolean),
      overview,
      nextAir,
      streaming,
    };
    metaCache.set(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function withProxiedPoster<T extends { posterUrl?: string | null }>(item: T): T {
  return { ...item, posterUrl: proxyMediaUrl(item.posterUrl) };
}


async function resolveItemFocus(item: UpNextItem): Promise<UpNextFocus | null> {
  const jellyfinWork = (async () => {
    let jellyfinHint = null as Awaited<ReturnType<typeof jellyfinFocusForLibraryItem>>;
    let seriesId: string | null = null;
    if (item.tmdbId || item.tvdbId) {
      const match = await lookupJellyfinByProviders({
        type: item.type,
        tmdbId: item.tmdbId,
        tvdbId: item.tvdbId,
        title: item.title,
      });
      if (match) {
        seriesId = item.type === 'tv' ? match.jellyfinId : null;
        jellyfinHint = await jellyfinFocusForLibraryItem({
          type: item.type,
          libraryId: match.jellyfinId,
        });
      }
    }
    return { jellyfinHint, seriesId };
  })();

  const tmdbWork =
    item.type === 'tv' && item.tmdbId
      ? fetchTmdbNewEpisodeCandidate(item.tmdbId)
      : Promise.resolve(null);

  const [{ jellyfinHint, seriesId }, tmdbNew] = await Promise.all([jellyfinWork, tmdbWork]);

  let focus = resolveUpNextFocus({
    mediaType: item.type,
    jellyfin: jellyfinHint,
    manual: item.progress || null,
    lastPlay: item.lastPlay
      ? {
          seasonNumber: item.lastPlay.seasonNumber ?? undefined,
          episodeNumber: item.lastPlay.episodeNumber ?? undefined,
          provider: item.lastPlay.provider,
          at: item.lastPlay.at,
        }
      : null,
    tmdbNew,
  });

  if (focus && focus.kind === 'episode' && !focus.jellyfinId && seriesId) {
    const episodeId = await attachJellyfinEpisodeId(seriesId, focus);
    if (episodeId) focus = { ...focus, jellyfinId: episodeId };
  }

  return focus;
}

/** Bound TMDB fan-out so schedule enrich does not 429 and empty airsToday. */
async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const worker = async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  };
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, () => worker()));
  return out;
}

const SCHEDULE_RESOLVE_CONCURRENCY = 6;

async function buildScheduleListPayload(revision: number): Promise<UpNextListPayload> {
  let store = ensureStore();
  let listRevision = revision;

  // Conditional Done → Coming Soon: watched TV with a future episode/season date only.
  const watchedTv = store.items.filter((i) => i.watched && i.type === 'tv');
  if (watchedTv.length) {
    const watchedSchedules = await mapPool(watchedTv, SCHEDULE_RESOLVE_CONCURRENCY, (item) =>
      resolveItemSchedule(item)
    );
    let reopened = false;
    for (let i = 0; i < watchedTv.length; i++) {
      const item = watchedTv[i];
      const schedule = watchedSchedules[i];
      const comingSoonEligible = isComingSoonSchedule(schedule, {
        forceQueue: item.forceQueue,
        forceComingSoon: item.forceComingSoon,
      });
      if (shouldReopenDoneTvForComingSoon(item, schedule, comingSoonEligible)) {
        item.watched = false;
        item.completedAt = null;
        reopened = true;
      }
    }
    if (reopened) {
      saveStore(store);
      store = ensureStore();
      listRevision = getUpNextRevision();
    }
  }

  const unwatched = store.items.filter((i) => !i.watched);
  const schedules = await mapPool(unwatched, SCHEDULE_RESOLVE_CONCURRENCY, (item) =>
    resolveItemSchedule(item)
  );

  const comingSoonFlags = unwatched.map((item, idx) =>
    isComingSoonSchedule(schedules[idx], {
      forceQueue: item.forceQueue,
      forceComingSoon: item.forceComingSoon,
    })
  );

  // Persist schedule bucket so normalizePriorities / PATCH keep Coming Soon
  // out of the active TV/Movies 1…N sequence.
  let scheduleDirty = false;
  for (let i = 0; i < unwatched.length; i += 1) {
    const flag = comingSoonFlags[i]!;
    const row = unwatched[i]!;
    if (Boolean(row.scheduleComingSoon) !== flag) {
      row.scheduleComingSoon = flag;
      scheduleDirty = true;
    }
  }
  if (scheduleDirty) {
    saveStore(store);
    store = ensureStore();
    listRevision = getUpNextRevision();
  }

  const enriched: EnrichedListItem[] = unwatched.map((item, idx) => {
    const live = store.items.find((s) => s.id === item.id) || item;
    const nextDate = schedules[idx].nextDate;
    return {
      ...withProxiedPoster(live),
      nextDate,
      nextDateKind: schedules[idx].kind,
      datePrecision: schedules[idx].precision,
      yearOnly: schedules[idx].yearOnly ?? null,
      airsToday: isIsoDateTodayPacific(nextDate),
      focus: null,
    };
  });

  const comingSoon = enriched
    .filter((_, idx) => comingSoonFlags[idx])
    .sort((a, b) => {
      const ta = a.nextDate ? Date.parse(a.nextDate) : Number.POSITIVE_INFINITY;
      const tb = b.nextDate ? Date.parse(b.nextDate) : Number.POSITIVE_INFINITY;
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      if (Number.isFinite(ta) !== Number.isFinite(tb)) return Number.isFinite(ta) ? -1 : 1;
      return a.title.localeCompare(b.title);
    });
  const comingIds = new Set(comingSoon.map((i) => i.id));
  const active = enriched
    .filter((i) => !comingIds.has(i.id))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'tv' ? -1 : 1;
      return a.priority - b.priority;
    });
  const completed = store.items
    .filter((i) => i.watched)
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === 'tv' ? -1 : 1;
      return a.priority - b.priority;
    })
    .map(withProxiedPoster);

  return {
    active,
    comingSoon,
    completed,
    revision: listRevision,
    focusPending: true,
  };
}

/**
 * Shared schedule (+ optional focus) payload for Home Today and other consumers.
 * Reuses the same cache as GET /api/up-next.
 */
export async function getUpNextListPayload(opts?: {
  waitForFocus?: boolean;
}): Promise<UpNextListPayload> {
  const revision = getUpNextRevision();
  const now = Date.now();
  const waitForFocus = Boolean(opts?.waitForFocus);

  if (
    listCache &&
    listCache.revision === revision &&
    now - listCache.at < LIST_CACHE_TTL_MS &&
    (listCache.focusReady || !waitForFocus)
  ) {
    if (!listCache.focusReady) void ensureFocusEnriched(revision);
    return listCache.payload;
  }

  const payload = await buildScheduleListPayload(revision);
  const nextRevision = payload.revision;
  listCache = {
    revision: nextRevision,
    at: Date.now(),
    payload,
    focusReady: false,
  };
  if (waitForFocus) {
    await ensureFocusEnriched(nextRevision);
    return listCache?.revision === nextRevision ? listCache.payload : payload;
  }
  void ensureFocusEnriched(nextRevision);
  return payload;
}

async function ensureFocusEnriched(revision: number): Promise<void> {
  if (listCache?.revision === revision && listCache.focusReady) return;
  if (focusJob && focusJobRevision === revision) return focusJob;

  focusJobRevision = revision;
  focusJob = (async () => {
    // Ensure we have a schedule payload to attach focuses onto.
    if (!listCache || listCache.revision !== revision) {
      const payload = await buildScheduleListPayload(revision);
      if (getUpNextRevision() !== revision) return;
      listCache = {
        revision,
        at: Date.now(),
        payload,
        focusReady: false,
      };
    }

    const store = ensureStore();
    const byId = new Map(store.items.map((i) => [i.id, i]));
    const activeIds = listCache.payload.active.map((i) => i.id);
    const focuses = await Promise.all(
      activeIds.map((id) => {
        const item = byId.get(id);
        return item ? resolveItemFocus(item) : Promise.resolve(null);
      })
    );

    if (getUpNextRevision() !== revision || !listCache || listCache.revision !== revision) {
      return;
    }

    const focusById = new Map(activeIds.map((id, idx) => [id, focuses[idx]]));
    const attach = (items: EnrichedListItem[]) =>
      items.map((item) =>
        focusById.has(item.id) ? { ...item, focus: focusById.get(item.id) ?? null } : item
      );

    listCache = {
      revision,
      at: Date.now(),
      focusReady: true,
      payload: {
        ...listCache.payload,
        active: attach(listCache.payload.active),
        comingSoon: listCache.payload.comingSoon.map((i) => ({ ...i, focus: null })),
        focusPending: false,
      },
    };
  })().finally(() => {
    if (focusJobRevision === revision) {
      focusJob = null;
    }
  });

  return focusJob;
}

upNextRouter.get('/', async (_req, res) => {
  const revision = getUpNextRevision();
  const now = Date.now();

  if (
    listCache &&
    listCache.revision === revision &&
    now - listCache.at < LIST_CACHE_TTL_MS &&
    listCache.focusReady
  ) {
    res.json(listCache.payload);
    return;
  }

  if (
    listCache &&
    listCache.revision === revision &&
    now - listCache.at < LIST_CACHE_TTL_MS &&
    !listCache.focusReady
  ) {
    void ensureFocusEnriched(revision);
    res.json(listCache.payload);
    return;
  }

  try {
    const payload = await buildScheduleListPayload(revision);
    const nextRevision = payload.revision;
    if (getUpNextRevision() !== nextRevision) {
      // Rare race: mutation during build — serve payload, enrich under latest revision.
      res.json(payload);
      void ensureFocusEnriched(getUpNextRevision());
      return;
    }
    listCache = {
      revision: nextRevision,
      at: Date.now(),
      payload,
      focusReady: false,
    };
    void ensureFocusEnriched(nextRevision);
    res.json(payload);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

upNextRouter.post('/', (req, res) => {
  const body = req.body || {};
  if (!body.title || !body.type) {
    res.status(400).json({ error: 'title and type required' });
    return;
  }
  const saved = createUpNextItem({
    type: body.type === 'tv' ? 'tv' : 'movie',
    title: String(body.title),
    year: body.year ?? null,
    overview: body.overview ? String(body.overview).trim() : '',
    posterUrl: body.posterUrl || null,
    tmdbId: body.tmdbId ?? null,
    tvdbId: body.tvdbId ?? null,
  });
  res.status(201).json(saved);
});

upNextRouter.put('/reorder', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : [];
  if (!ids.length) {
    res.status(400).json({ error: 'ids array required' });
    return;
  }
  const typeRaw = String(req.body?.type || '');
  const type = typeRaw === 'movie' || typeRaw === 'tv' ? typeRaw : null;
  let store = ensureStore();

  if (type) {
    store = applyTypeOrder(store, type, ids);
    saveStore(store);
  } else {
    // Legacy: reorder all unwatched as one list (still type-normalized on save).
  const byId = new Map(store.items.map((i) => [i.id, i]));
  const reordered: UpNextItem[] = [];
  for (const id of ids) {
    const item = byId.get(id);
    if (item && !item.watched) {
      reordered.push(item);
      byId.delete(id);
    }
  }
  for (const item of store.items) {
    if (!item.watched && byId.has(item.id)) reordered.push(item);
  }
  const completed = store.items.filter((i) => i.watched);
  store.items = [...reordered.map((item, idx) => ({ ...item, priority: idx + 1 })), ...completed];
  saveStore(store);
  }

  res.json({
    active: ensureStore().items.filter((i) => !i.watched),
    completed: ensureStore().items.filter((i) => i.watched),
  });
});

upNextRouter.patch('/:id', (req, res) => {
  const store = ensureStore();
  const item = store.items.find((i) => i.id === req.params.id);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (typeof req.body?.watched === 'boolean') {
    item.watched = req.body.watched;
    item.completedAt = req.body.watched ? new Date().toISOString() : null;
    if (!req.body.watched) {
      const maxActive = store.items.filter(
        (i) =>
          !i.watched &&
          i.type === item.type &&
          i.id !== item.id &&
          !isComingBucketItem(i)
      ).length;
      item.priority = maxActive + 1;
      item.scheduleComingSoon = false;
    }
  }
  if (typeof req.body?.forceQueue === 'boolean') {
    item.forceQueue = req.body.forceQueue;
    if (req.body.forceQueue) {
      // Pull to top of this type's Up Next when promoted from Coming Soon.
      item.forceComingSoon = false;
      item.scheduleComingSoon = false;
      item.watched = false;
      item.completedAt = null;
      item.priority = 0;
    }
  }
  if (typeof req.body?.forceComingSoon === 'boolean') {
    item.forceComingSoon = req.body.forceComingSoon;
    if (req.body.forceComingSoon) {
      item.forceQueue = false;
      item.scheduleComingSoon = true;
    }
  }
  if (typeof req.body?.priority === 'number' && Number.isFinite(req.body.priority)) {
    const target = Math.max(1, Math.floor(Number(req.body.priority)));
    const inComing = isComingBucketItem(item);
    const siblings = store.items
      .filter(
        (i) =>
          !i.watched &&
          i.type === item.type &&
          i.id !== item.id &&
          isComingBucketItem(i) === inComing
      )
      .sort((a, b) => a.priority - b.priority);
    const next = [...siblings];
    next.splice(Math.min(target - 1, next.length), 0, item);
    next.forEach((row, idx) => {
      row.priority = idx + 1;
    });
  }
  if (req.body?.progress === null) {
    item.progress = null;
  } else if (req.body?.progress && typeof req.body.progress === 'object') {
    const seasonNumber = Number(req.body.progress.seasonNumber);
    const episodeNumber = Number(req.body.progress.episodeNumber);
    if (
      !Number.isFinite(seasonNumber) ||
      !Number.isFinite(episodeNumber) ||
      seasonNumber < 1 ||
      episodeNumber < 1
    ) {
      res.status(400).json({ error: 'progress.seasonNumber and progress.episodeNumber required' });
      return;
    }
    item.progress = { seasonNumber, episodeNumber };
  }
  if (req.body?.lastPlay === null) {
    item.lastPlay = null;
  } else if (req.body?.lastPlay && typeof req.body.lastPlay === 'object') {
    item.lastPlay = {
      provider: typeof req.body.lastPlay.provider === 'string' ? req.body.lastPlay.provider : null,
      seasonNumber:
        typeof req.body.lastPlay.seasonNumber === 'number' ? req.body.lastPlay.seasonNumber : null,
      episodeNumber:
        typeof req.body.lastPlay.episodeNumber === 'number' ? req.body.lastPlay.episodeNumber : null,
      at: new Date().toISOString(),
    };
  }
  saveStore(store);
  res.json(ensureStore().items.find((i) => i.id === item.id));
});

upNextRouter.delete('/:id', (req, res) => {
  const store = ensureStore();
  const before = store.items.length;
  store.items = store.items.filter((i) => i.id !== req.params.id);
  if (store.items.length === before) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  saveStore(store);
  res.json({ ok: true });
});

upNextRouter.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.status(400).json({ error: 'q required' });
    return;
  }
  if (!config.tmdb.apiKey && !config.tmdb.accessToken && !config.tvdb.apiKey) {
    res.status(503).json({ error: 'Set TMDB and/or TVDB credentials in .env' });
    return;
  }

  type Hit = {
    type: 'movie' | 'tv';
    tmdbId: number | null;
    tvdbId: number | null;
    title: string;
    year: number | null;
    overview: string;
    posterUrl: string | null;
    source: 'tmdb' | 'tvdb' | 'both';
    nextAir?: NextAirInfo | null;
    streaming?: StreamingInfo | null;
  };

  const hits: Hit[] = [];

  const pushHit = (hit: Hit) => {
    const key = `${hit.type}:${hit.title.toLowerCase()}:${hit.year || ''}`;
    const existing = hits.find(
      (h) =>
        (hit.tmdbId && h.tmdbId === hit.tmdbId) ||
        (hit.tvdbId && h.tvdbId === hit.tvdbId) ||
        `${h.type}:${h.title.toLowerCase()}:${h.year || ''}` === key
    );
    if (existing) {
      if (hit.tmdbId && !existing.tmdbId) existing.tmdbId = hit.tmdbId;
      if (hit.tvdbId && !existing.tvdbId) existing.tvdbId = hit.tvdbId;
      if (hit.posterUrl && !existing.posterUrl) existing.posterUrl = hit.posterUrl;
      if (hit.overview && (!existing.overview || hit.overview.length > existing.overview.length)) {
        existing.overview = hit.overview;
      }
      if (existing.tmdbId && existing.tvdbId) existing.source = 'both';
      return;
    }
    hits.push(hit);
  };

  try {
    const tasks: Promise<void>[] = [];

    if (config.tmdb.apiKey || config.tmdb.accessToken) {
      tasks.push(
        (async () => {
          const url = tmdbUrl('/search/multi', {
            query: q,
            include_adult: 'false',
            language: 'en-US',
            page: '1',
          });
          const r = await fetch(url, {
            headers: tmdbHeaders(),
            signal: AbortSignal.timeout(8000),
          });
          const data = (await r.json()) as {
            results?: Array<{
              id: number;
              media_type?: string;
              title?: string;
              name?: string;
              release_date?: string;
              first_air_date?: string;
              overview?: string;
              poster_path?: string | null;
            }>;
          };
          if (!r.ok) return;
          for (const item of data.results || []) {
            const media = item.media_type;
            if (media !== 'movie' && media !== 'tv') continue;
            const title = item.title || item.name || 'Untitled';
            const date = item.release_date || item.first_air_date || '';
            pushHit({
              type: media,
              tmdbId: item.id,
              tvdbId: null,
              title,
              year: date ? Number(date.slice(0, 4)) : null,
              overview: item.overview || '',
              posterUrl: proxyMediaUrl(
                item.poster_path ? `https://image.tmdb.org/t/p/w185${item.poster_path}` : null
              ),
              source: 'tmdb',
            });
          }
        })()
      );
    }

    if (config.tvdb.apiKey) {
      tasks.push(
        (async () => {
          const token = await getTvdbToken();
          if (!token) return;

          const tvdbRes = await fetch(
            `https://api4.thetvdb.com/v4/search?query=${encodeURIComponent(q)}`,
            {
              headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
              signal: AbortSignal.timeout(8000),
            }
          );
          const tvdbData = (await tvdbRes.json()) as {
            data?: Array<{
              tvdb_id?: string | number;
              type?: string;
              name?: string;
              year?: string;
              image_url?: string;
              overview?: string;
            }>;
          };
          if (!tvdbRes.ok) return;

          for (const item of tvdbData.data || []) {
            const rawType = (item.type || '').toLowerCase();
            let type: 'movie' | 'tv' | null = null;
            if (rawType.includes('series') || rawType === 'tv') type = 'tv';
            else if (rawType.includes('movie')) type = 'movie';
            if (!type || !item.tvdb_id || !item.name) continue;

            pushHit({
              type,
              tmdbId: null,
              tvdbId: Number(item.tvdb_id),
              title: item.name,
              year: item.year ? Number(String(item.year).slice(0, 4)) : null,
              overview: item.overview || '',
              posterUrl: proxyMediaUrl(item.image_url || null),
              source: 'tvdb',
            });
          }
        })()
      );
    }

    await Promise.all(tasks);

    // Prefer entries with posters / dual IDs, then title match closeness
    const qLower = q.toLowerCase();
    hits.sort((a, b) => {
      const score = (h: Hit) => {
        let s = 0;
        if (h.title.toLowerCase() === qLower) s += 100;
        else if (h.title.toLowerCase().startsWith(qLower)) s += 40;
        if (h.posterUrl) s += 10;
        if (h.source === 'both') s += 15;
        if (h.tmdbId) s += 5;
        if (h.tvdbId) s += 5;
        return s;
      };
      return score(b) - score(a);
    });

    // Return search hits immediately — do not block on next-air / streaming
    // enrichment (that was ~24 TMDB detail calls and made Pi/NAS search feel dead).
    // Schedule labels fill in when the title is added / meta is loaded.
    res.json({ results: hits.slice(0, 20) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
