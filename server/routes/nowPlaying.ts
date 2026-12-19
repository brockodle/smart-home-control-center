import { Router } from 'express';
import { config } from '../config.js';
import {
  resolveNowPlayingMeta,
  searchNowPlayingTitles,
  searchScopeForApp,
  invalidateNowPlayingMetaCache,
  lookupTmdbLogo,
  type NowPlayingMeta,
  type NowPlayingMetaQuery,
} from '../lib/nowPlayingMeta.js';
import { getAudnexusBook, parseAudibleAsin } from '../lib/audnexusClient.js';
import { youtubeHqThumbUrl } from '../lib/youtubeClient.js';
import {
  mapTmdbEpisodes,
  mapTmdbSeasons,
  tmdbConfigured,
  tmdbHeaders,
  tmdbUrl,
} from '../lib/tmdbClient.js';
import {
  loadAudibleLibraryBooks,
  matchAudibleLibraryBook,
} from '../lib/audibleLibraryMatch.js';
import { audiobookBookFingerprint } from '../lib/audiobookIdentity.js';
import { getOpenLibraryWork } from '../lib/openLibraryClient.js';
import {
  absItemCoverApiPath,
  findAbsShelfForSearchPick,
  getAbsLibraryItem,
  itemAuthor,
  itemTitle,
  matchAbsLibraryItem,
} from '../lib/audiobookshelfClient.js';
import {
  castCorrectionKey,
  clearCorrection,
  dismissMatch,
  setEpisodeOverride,
  setOverride,
} from '../lib/nowPlayingCorrections.js';
import { syncUpNextFromNowPlayingMeta } from '../lib/upNextFromNowPlayingMeta.js';
import {
  requestAudibleProgressSyncSoon,
  noteUndownloadedAudibleProgress,
} from '../lib/audibleProgressSync.js';
import {
  listAppRecents,
  normalizeAppKey,
  recordAppRecent,
  recordWatch,
  setSeriesActor,
} from '../lib/nowPlayingHistory.js';
import { listUpNextItems } from './upNext.js';
import {
  getPreferredEntity,
  setPreferredEntity,
} from '../lib/nowPlayingPreferences.js';
import { getNpChromeRevision } from '../lib/nowPlayingChromeSync.js';
import {
  getNativeAppPresenceGeneration,
  noteNativeAppPresence,
} from '../lib/nativeAppPresence.js';
import { nativeContentFingerprint } from '../lib/nativeEpisodePin.js';

export const nowPlayingRouter = Router();

nowPlayingRouter.use((_req, res, next) => {
  if (!config.ha.token) {
    res.status(503).json({ error: 'Set HA_TOKEN in .env' });
    return;
  }
  next();
});

/** Enrich cast/session title via TMDB / YouTube / Open Library. */
function noteUndownloadedFromMeta(q: NowPlayingMetaQuery, meta: NowPlayingMeta): void {
  void noteUndownloadedAudibleProgress({
    appName: q.appName,
    title: q.title,
    artist: q.artist,
    album: q.album || q.seriesTitle,
    mediaContentId: q.mediaContentId,
    durationSec: q.durationSec,
    positionSec: q.positionSec,
    audibleAsin: meta.audibleAsin,
    absItemId: meta.absItemId,
    bookTitle: meta.title,
    bookAuthor: meta.artist,
    coverUrl: meta.posterUrl,
    bookDurationSec: q.durationSec,
    entityId: q.entityId,
    deviceName: q.deviceName,
  }).catch(() => {});
}

async function resolveNowPlayingMetaNoted(q: NowPlayingMetaQuery): Promise<NowPlayingMeta> {
  const meta = await resolveNowPlayingMeta(q);
  noteUndownloadedFromMeta(q, meta);
  return meta;
}

nowPlayingRouter.get('/now-playing/meta', async (req, res) => {
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const pos = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const meta = await resolveNowPlayingMetaNoted({
    title: typeof req.query.title === 'string' ? req.query.title : null,
    seriesTitle: typeof req.query.seriesTitle === 'string' ? req.query.seriesTitle : null,
    season: num(req.query.season),
    episode: num(req.query.episode),
    contentType: typeof req.query.contentType === 'string' ? req.query.contentType : null,
    appName: typeof req.query.appName === 'string' ? req.query.appName : null,
    mediaContentId:
      typeof req.query.mediaContentId === 'string' ? req.query.mediaContentId : null,
    artist: typeof req.query.artist === 'string' ? req.query.artist : null,
    album: typeof req.query.album === 'string' ? req.query.album : null,
    durationSec: num(req.query.durationSec),
    positionSec: pos(req.query.positionSec),
    deviceName: typeof req.query.deviceName === 'string' ? req.query.deviceName : null,
    username: req.user?.username || null,
    entityId: typeof req.query.entityId === 'string' ? req.query.entityId : null,
    presenceGeneration: num(req.query.presenceGeneration),
  });
  res.json(meta);
});

nowPlayingRouter.get('/now-playing/meta/search', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const appName = typeof req.query.appName === 'string' ? req.query.appName : null;
  const contentType =
    typeof req.query.contentType === 'string' ? req.query.contentType : null;
  const mediaContentId =
    typeof req.query.mediaContentId === 'string' ? req.query.mediaContentId : null;
  const artist = typeof req.query.artist === 'string' ? req.query.artist : null;
  const album = typeof req.query.album === 'string' ? req.query.album : null;
  const deviceName = typeof req.query.deviceName === 'string' ? req.query.deviceName : null;
  const title = typeof req.query.title === 'string' ? req.query.title : null;
  const durationSec =
    Number.isFinite(Number(req.query.durationSec)) && Number(req.query.durationSec) > 0
      ? Number(req.query.durationSec)
      : null;
  const searchMode =
    req.query.mode === 'episode' || req.query.episode === '1' || req.query.episode === 'true'
      ? ('episode' as const)
      : ('default' as const);
  const scope = searchScopeForApp(appName, contentType, mediaContentId, {
    title,
    artist,
    album,
    durationSec,
    deviceName,
  });
  if (scope === 'youtube' && !config.youtube.apiKey && searchMode !== 'episode') {
    res.json({ results: [], error: 'youtube_unconfigured' });
    return;
  }
  // Video apps + explicit episode search: seed from recent + Up Next shows.
  const seedShows: Array<{ tmdbId: number; title?: string | null }> = [];
  if (scope === 'video' || searchMode === 'episode') {
    const username = req.user?.username || '';
    const seen = new Set<number>();
    const addShow = (tmdbId?: number | null, showTitle?: string | null) => {
      const id = Number(tmdbId);
      if (!(id > 0) || seen.has(id)) return;
      seen.add(id);
      seedShows.push({ tmdbId: id, title: showTitle });
    };
    if (username && appName) {
      for (const r of listAppRecents(username, appName)) {
        if (r.type === 'tv') addShow(r.tmdbId, r.title);
      }
    }
    for (const item of listUpNextItems()) {
      if (item.watched || item.type !== 'tv') continue;
      addShow(item.tmdbId, item.title);
      if (seedShows.length >= 16) break;
    }
  }
  const results = await searchNowPlayingTitles(q, {
    appName,
    contentType,
    mediaContentId,
    artist,
    album,
    durationSec,
    deviceName,
    title,
    seedShows: seedShows.length ? seedShows : undefined,
    mode: searchMode,
    interactive: true,
  });
  res.json({ results });
});

/** TMDB seasons for NP Correct episode picker (no Up Next item id required). */
nowPlayingRouter.get('/now-playing/meta/tv/:tmdbId/seasons', async (req, res) => {
  if (!tmdbConfigured()) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const tmdbId = Number(req.params.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    res.status(400).json({ error: 'invalid_tmdb_id' });
    return;
  }
  try {
    const r = await fetch(tmdbUrl(`/tv/${tmdbId}`, { language: 'en-US' }), {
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

nowPlayingRouter.get('/now-playing/meta/tv/:tmdbId/seasons/:seasonNumber', async (req, res) => {
  if (!tmdbConfigured()) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const tmdbId = Number(req.params.tmdbId);
  const seasonNumber = Number(req.params.seasonNumber);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    res.status(400).json({ error: 'invalid_tmdb_id' });
    return;
  }
  if (!Number.isFinite(seasonNumber) || seasonNumber < 1) {
    res.status(400).json({ error: 'invalid_season' });
    return;
  }
  try {
    const r = await fetch(
      tmdbUrl(`/tv/${tmdbId}/season/${seasonNumber}`, { language: 'en-US' }),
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
    res.json({ episodes: mapTmdbEpisodes(data.episodes) });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Logo-only TMDB lookup (e.g. Jellyfin Now Playing title wordmark). */
nowPlayingRouter.get('/now-playing/meta/logo', async (req, res) => {
  const tmdbIdRaw = Number(req.query.tmdbId);
  const type =
    req.query.type === 'movie' ? 'movie' : req.query.type === 'tv' ? 'tv' : null;
  const logo = await lookupTmdbLogo({
    title: typeof req.query.title === 'string' ? req.query.title : null,
    type,
    tmdbId: Number.isFinite(tmdbIdRaw) && tmdbIdRaw > 0 ? tmdbIdRaw : null,
  });
  res.json(logo);
});

/** Cold-start suggestions for an app: user recents, else active Up Next titles. */
nowPlayingRouter.get('/now-playing/suggestions', async (req, res) => {
  const app = typeof req.query.app === 'string' ? req.query.app : '';
  const username = req.user?.username || '';
  const appKey = normalizeAppKey(app);
  const recent = username && appKey ? listAppRecents(username, app) : [];
  if (recent.length) {
    res.json({ source: 'history', suggestions: recent.slice(0, 8) });
    return;
  }
  const tokens = appKey.split('_').filter((t) => t.length > 2);
  const active = listUpNextItems().filter((i) => !i.watched);
  const scored = active
    .map((i) => {
      const title = i.title.toLowerCase();
      const score = tokens.reduce((n, t) => n + (title.includes(t) ? 1 : 0), 0);
      return { i, score };
    })
    .sort((a, b) => b.score - a.score || a.i.priority - b.i.priority);
  const picked = (scored.some((s) => s.score > 0) ? scored.filter((s) => s.score > 0) : scored)
    .slice(0, 8)
    .map(({ i }) => ({
      tmdbId: i.tmdbId || undefined,
      type: i.type as 'tv' | 'movie',
      title: i.title,
      posterUrl: i.posterUrl || null,
      seasonNumber: i.progress?.seasonNumber,
      episodeNumber: i.progress?.episodeNumber,
      at: new Date().toISOString(),
      source: 'upnext' as const,
    }));
  res.json({ source: 'upnext', suggestions: picked });
});

function castQueryFromBody(body: Record<string, unknown>) {
  const durationRaw = Number(body.durationSec);
  const positionRaw = Number(body.positionSec);
  const presenceRaw = Number(body.presenceGeneration);
  return {
    title: typeof body.title === 'string' ? body.title : null,
    seriesTitle: typeof body.seriesTitle === 'string' ? body.seriesTitle : null,
    contentType: typeof body.contentType === 'string' ? body.contentType : null,
    appName: typeof body.appName === 'string' ? body.appName : null,
    mediaContentId: typeof body.mediaContentId === 'string' ? body.mediaContentId : null,
    artist: typeof body.artist === 'string' ? body.artist : null,
    album: typeof body.album === 'string' ? body.album : null,
    durationSec: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
    positionSec: Number.isFinite(positionRaw) && positionRaw >= 0 ? positionRaw : null,
    deviceName: typeof body.deviceName === 'string' ? body.deviceName : null,
    entityId: typeof body.entityId === 'string' ? body.entityId : null,
    presenceGeneration:
      Number.isFinite(presenceRaw) && presenceRaw > 0 ? Math.floor(presenceRaw) : null,
  };
}

/**
 * Align Correct write keys with resolveNowPlayingMeta: note/read presence so
 * overrides land under `|pres:N` instead of an orphaned title-only key.
 */
function castQueryWithPresence(body: Record<string, unknown>) {
  const q = castQueryFromBody(body);
  let presenceGeneration = q.presenceGeneration;
  if (q.entityId) {
    const noted = noteNativeAppPresence({
      entityId: q.entityId,
      appName: q.appName,
      present: true,
    });
    if (noted.generation > 0) presenceGeneration = noted.generation;
  }
  if (!presenceGeneration && q.entityId) {
    presenceGeneration = getNativeAppPresenceGeneration(q.entityId);
  }
  return { ...q, presenceGeneration };
}

function parseCorrectionType(
  raw: unknown
): 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | null {
  if (
    raw === 'tv' ||
    raw === 'movie' ||
    raw === 'youtube' ||
    raw === 'audiobook' ||
    raw === 'music'
  ) {
    return raw;
  }
  return null;
}

/** Mark current enrich as inaccurate — clear local enrich for this cast title. */
nowPlayingRouter.post('/now-playing/meta/dismiss', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const type = parseCorrectionType(body.type);
  const tmdbId = Number(body.tmdbId);
  const youtubeVideoId =
    typeof body.youtubeVideoId === 'string' ? body.youtubeVideoId.trim() : '';
  const openLibraryKey =
    typeof body.openLibraryKey === 'string' ? body.openLibraryKey.trim() : '';
  const audibleAsin =
    typeof body.audibleAsin === 'string' ? body.audibleAsin.trim() : '';
  const absItemId =
    typeof body.absItemId === 'string' ? body.absItemId.trim() : '';
  const musicBrainzId =
    typeof body.musicBrainzId === 'string' ? body.musicBrainzId.trim() : '';

  if (!type) {
    res.status(400).json({ error: 'type (tv|movie|youtube|audiobook|music) required' });
    return;
  }
  if ((type === 'tv' || type === 'movie') && (!Number.isFinite(tmdbId) || tmdbId <= 0)) {
    res.status(400).json({ error: 'tmdbId and type (tv|movie) required' });
    return;
  }
  if (type === 'youtube' && !youtubeVideoId) {
    res.status(400).json({ error: 'youtubeVideoId required' });
    return;
  }
  if (type === 'audiobook' && !openLibraryKey && !audibleAsin && !absItemId) {
    res.status(400).json({ error: 'audibleAsin, openLibraryKey, or absItemId required' });
    return;
  }
  if (type === 'music' && !musicBrainzId) {
    res.status(400).json({ error: 'musicBrainzId required' });
    return;
  }

  const q = castQueryWithPresence(body);
  const key = castCorrectionKey(q);
  const username = req.user?.username || null;
  dismissMatch(
    key,
    {
      tmdbId: Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : undefined,
      youtubeVideoId: youtubeVideoId || undefined,
      openLibraryKey: openLibraryKey || undefined,
      audibleAsin: audibleAsin || undefined,
      absItemId: absItemId || undefined,
      musicBrainzId: musicBrainzId || undefined,
      type,
      title: typeof body.matchTitle === 'string' ? body.matchTitle : undefined,
    },
    username
  );
  invalidateNowPlayingMetaCache();
  const meta = await resolveNowPlayingMetaNoted({
    ...q,
    season: Number(body.season) > 0 ? Number(body.season) : null,
    episode: Number(body.episode) > 0 ? Number(body.episode) : null,
    username,
  });
  res.json({ ok: true, key, meta });
});

/** Manually assign the correct title for this cast session. */
nowPlayingRouter.post('/now-playing/meta/override', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const type = parseCorrectionType(body.type);
  const tmdbId = Number(body.tmdbId);
  const youtubeVideoId =
    typeof body.youtubeVideoId === 'string' ? body.youtubeVideoId.trim() : '';
  const openLibraryKey =
    typeof body.openLibraryKey === 'string' ? body.openLibraryKey.trim() : '';
  const audibleAsin =
    typeof body.audibleAsin === 'string' ? body.audibleAsin.trim() : '';
  const absItemIdIn =
    typeof body.absItemId === 'string' ? body.absItemId.trim() : '';
  const musicBrainzId =
    typeof body.musicBrainzId === 'string' ? body.musicBrainzId.trim() : '';
  const skipShelfMatch = body.skipShelfMatch === true;
  const confirmShelf = body.confirmShelf === true;

  if (!type) {
    res.status(400).json({ error: 'type (tv|movie|youtube|audiobook|music) required' });
    return;
  }
  if ((type === 'tv' || type === 'movie') && (!Number.isFinite(tmdbId) || tmdbId <= 0)) {
    res.status(400).json({ error: 'tmdbId and type (tv|movie) required' });
    return;
  }
  if (type === 'youtube' && !youtubeVideoId) {
    res.status(400).json({ error: 'youtubeVideoId required' });
    return;
  }
  if (type === 'audiobook' && !openLibraryKey && !audibleAsin && !absItemIdIn) {
    res.status(400).json({ error: 'audibleAsin, openLibraryKey, or absItemId required' });
    return;
  }
  if (type === 'music' && !musicBrainzId) {
    res.status(400).json({ error: 'musicBrainzId required' });
    return;
  }

  const season = Number(body.season) > 0 ? Math.floor(Number(body.season)) : null;
  const episode = Number(body.episode) > 0 ? Math.floor(Number(body.episode)) : null;
  const q = castQueryWithPresence(body);
  const key = castCorrectionKey(q);
  const username = req.user?.username || null;
  const matchTitle = typeof body.matchTitle === 'string' ? body.matchTitle : undefined;
  const clientPoster =
    typeof body.posterUrl === 'string' && body.posterUrl.trim() ? body.posterUrl.trim() : null;

  let resolvedAbsItemId = absItemIdIn;
  let shelfTitle = matchTitle;
  let shelfPoster = clientPoster;

  if (type === 'audiobook' && !skipShelfMatch && !absItemIdIn) {
    const shelf = await findAbsShelfForSearchPick({
      pickTitle: matchTitle,
      pickAuthor:
        typeof body.pickAuthor === 'string' && body.pickAuthor.trim()
          ? body.pickAuthor.trim()
          : q.artist,
      pickAsin: audibleAsin,
      contextTitle: q.title,
      contextArtist: q.artist,
      contextAlbum: q.album,
      contextDurationSec: q.durationSec,
      deviceName: q.deviceName,
    }).catch(() => null);
    if (shelf) {
      const alreadyPicked = Boolean(absItemIdIn && absItemIdIn === shelf.item.id);
      if (!alreadyPicked && !confirmShelf && !shelf.exact) {
        res.json({
          ok: true,
          needsConfirm: true,
          shelfCandidate: {
            absItemId: shelf.item.id,
            title: itemTitle(shelf.item),
            author: itemAuthor(shelf.item) || null,
            posterUrl: absItemCoverApiPath(shelf.item.id, 240),
            score: shelf.score,
            matchedFrom: shelf.matchedFrom,
          },
        });
        return;
      }
      if (confirmShelf || shelf.exact || alreadyPicked) {
        resolvedAbsItemId = shelf.item.id;
        shelfTitle = itemTitle(shelf.item) || matchTitle;
        shelfPoster = absItemCoverApiPath(shelf.item.id, 480) || clientPoster;
      }
    }
  }
  if (confirmShelf && absItemIdIn && !resolvedAbsItemId) {
    resolvedAbsItemId = absItemIdIn;
  }

  // When Correct picks Open Library only, still try to pin Audible ASIN for covers/progress.
  // Never use duration alone here — that swapped Sandworm → Harry Potter (~same runtime).
  let resolvedAsin = audibleAsin ? parseAudibleAsin(audibleAsin) || audibleAsin : '';
  let stickyPoster = shelfPoster || clientPoster;
  if (type === 'audiobook' && resolvedAbsItemId) {
    const absItem = await getAbsLibraryItem(resolvedAbsItemId).catch(() => null);
    if (absItem) {
      const shelfAsin = parseAudibleAsin(absItem.media?.metadata?.asin || '');
      if (shelfAsin) resolvedAsin = resolvedAsin || shelfAsin;
      stickyPoster = absItemCoverApiPath(absItem.id, 480) || stickyPoster;
      shelfTitle = itemTitle(absItem) || shelfTitle;
    }
  }
  if (type === 'audiobook' && !resolvedAsin && matchTitle) {
    try {
      const library = await loadAudibleLibraryBooks();
      const hit = matchAudibleLibraryBook(library, {
        title: matchTitle,
        artist: q.artist,
        // Intentionally omit durationSec: Correct title is authoritative.
      });
      if (hit && hit.score >= 72) {
        resolvedAsin = hit.book.asin;
        stickyPoster = stickyPoster || hit.book.coverUrl || null;
      }
    } catch {
      /* best-effort */
    }
  }
  if (type === 'audiobook' && resolvedAsin && !stickyPoster) {
    try {
      const book = await getAudnexusBook(resolvedAsin).catch(() => null);
      stickyPoster = book?.coverUrl || null;
      if (!stickyPoster) {
        const library = await loadAudibleLibraryBooks();
        stickyPoster = library.find((b) => b.asin === resolvedAsin)?.coverUrl || null;
      }
    } catch {
      /* best-effort */
    }
  }
  if (type === 'music' && musicBrainzId && !stickyPoster) {
    stickyPoster = `https://coverartarchive.org/release-group/${encodeURIComponent(musicBrainzId)}/front-250`;
  }
  if (type === 'youtube' && youtubeVideoId && !stickyPoster) {
    stickyPoster = youtubeHqThumbUrl(youtubeVideoId);
  }

  try {
    const bookFp = audiobookBookFingerprint({
      mediaContentId: q.mediaContentId,
      title: q.title,
      album: q.album,
      seriesTitle: q.seriesTitle,
      artist: q.artist,
      durationSec: q.durationSec,
    });
    const tvFingerprint =
      type === 'tv' || type === 'movie'
        ? nativeContentFingerprint({
            title: matchTitle || q.title,
            seriesTitle: matchTitle || q.seriesTitle || q.title,
            season,
            episode,
            mediaContentId: q.mediaContentId,
            presenceGeneration: q.presenceGeneration,
          })
        : undefined;
    setOverride(
      key,
      {
        tmdbId: Number.isFinite(tmdbId) && tmdbId > 0 ? tmdbId : undefined,
        youtubeVideoId: youtubeVideoId || undefined,
        openLibraryKey: openLibraryKey || undefined,
        audibleAsin: resolvedAsin || undefined,
        absItemId: resolvedAbsItemId || undefined,
        musicBrainzId: musicBrainzId || undefined,
        type,
        title: shelfTitle || matchTitle,
        posterUrl: stickyPoster,
        seasonNumber: season,
        episodeNumber: episode,
        contentFingerprint:
          type === 'audiobook'
            ? bookFp && bookFp !== 'unknown'
              ? bookFp
              : resolvedAbsItemId
                ? `abs:${resolvedAbsItemId}`
                : undefined
            : type === 'music' && musicBrainzId
              ? `musicbrainz:${musicBrainzId}`
              : tvFingerprint,
        mediaContentId: q.mediaContentId || resolvedAsin || undefined,
      },
      username
    );
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  invalidateNowPlayingMetaCache();
  let meta = await resolveNowPlayingMetaNoted({
    ...q,
    season,
    episode,
    username,
  });
  // If Audible/Open Library lookup failed after a valid override, still surface
  // the user's pick so Correct does not leave NP in a blank error state.
  if ((!meta.matched || meta.confident === false) && type === 'audiobook') {
    const title = (shelfTitle || matchTitle || '').trim() || meta.title || 'Audiobook';
    if (resolvedAbsItemId) {
      const absItem = await getAbsLibraryItem(resolvedAbsItemId).catch(() => null);
      const cover = absItemCoverApiPath(resolvedAbsItemId, 480);
      meta = {
        matched: true,
        confident: true,
        matchScore: 100,
        source: 'override',
        type: 'audiobook',
        absItemId: resolvedAbsItemId,
        audibleAsin: resolvedAsin || undefined,
        openLibraryKey: openLibraryKey || undefined,
        title: absItem ? itemTitle(absItem) : title,
        artist: absItem ? itemAuthor(absItem) || null : null,
        posterUrl: cover || stickyPoster || null,
        backdropUrl: cover || stickyPoster || null,
        correction: meta.correction,
      };
    } else if (resolvedAsin) {
      const book = await getAudnexusBook(resolvedAsin).catch(() => null);
      const library = !book?.coverUrl ? await loadAudibleLibraryBooks().catch(() => []) : [];
      const libBook = library.find((b) => b.asin === resolvedAsin);
      meta = {
        matched: true,
        confident: true,
        matchScore: 100,
        source: 'override',
        type: 'audiobook',
        audibleAsin: resolvedAsin,
        openLibraryKey: openLibraryKey || undefined,
        title: book?.title || title,
        artist: book?.author || null,
        overview: book?.overview || null,
        year: book?.year || null,
        posterUrl: book?.coverUrl || libBook?.coverUrl || stickyPoster || null,
        backdropUrl: book?.coverUrl || libBook?.coverUrl || stickyPoster || null,
        correction: meta.correction,
      };
    } else if (openLibraryKey) {
      const book = await getOpenLibraryWork(openLibraryKey).catch(() => null);
      let posterUrl = book?.coverUrl || stickyPoster || meta.posterUrl || null;
      let artist = book?.author || null;
      let overview = book?.overview || null;
      let year = book?.year || null;
      let asin: string | undefined;
      if (!posterUrl) {
        const library = await loadAudibleLibraryBooks().catch(() => []);
        const libHit = matchAudibleLibraryBook(library, {
          title: book?.title || title,
          artist,
        });
        if (libHit) {
          posterUrl = libHit.book.coverUrl;
          asin = libHit.book.asin;
          artist = artist || libHit.book.author || null;
        } else {
          const absHit = await matchAbsLibraryItem({
            title: book?.title || title,
            artist,
          }).catch(() => null);
          if (absHit) {
            posterUrl = absItemCoverApiPath(absHit.item.id, 480) || null;
            asin = parseAudibleAsin(absHit.item.media?.metadata?.asin || '') || undefined;
          }
        }
      }
      meta = {
        matched: true,
        confident: true,
        matchScore: 100,
        source: 'override',
        type: 'audiobook',
        openLibraryKey,
        audibleAsin: asin,
        title: book?.title || title,
        artist,
        overview,
        year,
        posterUrl,
        backdropUrl: posterUrl,
        correction: meta.correction,
      };
    }
  } else if (type === 'audiobook' && !meta.posterUrl && stickyPoster) {
    meta = { ...meta, posterUrl: stickyPoster, backdropUrl: meta.backdropUrl || stickyPoster };
  } else if (type === 'music' && (!meta.matched || meta.confident === false) && musicBrainzId) {
    meta = {
      matched: true,
      confident: true,
      matchScore: 100,
      source: 'override',
      type: 'music',
      musicBrainzId,
      title: (matchTitle && matchTitle.trim()) || meta.title || 'Album',
      posterUrl: stickyPoster,
      backdropUrl: stickyPoster,
      correction: meta.correction,
    };
  } else if (type === 'music' && !meta.posterUrl && stickyPoster) {
    meta = { ...meta, posterUrl: stickyPoster, backdropUrl: meta.backdropUrl || stickyPoster };
  } else if (type === 'youtube' && (!meta.matched || meta.confident === false) && youtubeVideoId) {
    meta = {
      matched: true,
      confident: true,
      matchScore: 100,
      source: 'override',
      type: 'youtube',
      youtubeVideoId,
      title: (matchTitle && matchTitle.trim()) || meta.title || 'YouTube',
      posterUrl: stickyPoster,
      backdropUrl: stickyPoster,
      correction: meta.correction,
    };
  } else if (type === 'youtube' && !meta.posterUrl && stickyPoster) {
    meta = { ...meta, posterUrl: stickyPoster, backdropUrl: meta.backdropUrl || stickyPoster };
  } else if (
    (type === 'tv' || type === 'movie') &&
    (!meta.matched || meta.confident === false) &&
    Number.isFinite(tmdbId) &&
    tmdbId > 0
  ) {
    meta = {
      matched: true,
      confident: true,
      matchScore: 100,
      source: 'override',
      type,
      tmdbId,
      title: (matchTitle && matchTitle.trim()) || meta.title || 'Title',
      posterUrl: stickyPoster || meta.posterUrl || null,
      backdropUrl: stickyPoster || meta.posterUrl || null,
      seasonNumber: season,
      episodeNumber: episode,
      correction: meta.correction,
    };
  }
  noteUndownloadedFromMeta(q, meta);
  const upNext = syncUpNextFromNowPlayingMeta(meta);
  if (username) {
    try {
      if (type === 'tv' || type === 'movie') {
        recordAppRecent(username, q.appName, {
          tmdbId,
          type,
          title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Title',
          posterUrl: meta.posterUrl,
          seasonNumber: season || undefined,
          episodeNumber: episode || undefined,
          source: 'override',
        });
      } else if (type === 'youtube' && youtubeVideoId) {
        recordAppRecent(username, q.appName, {
          youtubeVideoId,
          type: 'youtube',
          title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Video',
          posterUrl: meta.posterUrl,
          source: 'override',
        });
      } else if (type === 'audiobook') {
        recordAppRecent(username, q.appName, {
          type: 'audiobook',
          title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Audiobook',
          posterUrl: meta.posterUrl || stickyPoster,
          source: 'override',
        });
      }
      if (type === 'tv' && tmdbId > 0 && season && episode) {
        recordWatch(username, {
          tmdbId,
          type: 'tv',
          title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Title',
          seasonNumber: season,
          episodeNumber: episode,
          appKey: normalizeAppKey(q.appName) || undefined,
          source: 'override',
        });
      } else if (type === 'tv' && tmdbId > 0) {
        setSeriesActor(tmdbId, username);
      }
    } catch {
      /* history is best-effort */
    }
  }
  if (type === 'audiobook' && resolvedAbsItemId) {
    requestAudibleProgressSyncSoon();
  }
  res.json({ ok: true, key, meta, upNext });
});

/** Set / correct season+episode for a known (or just-chosen) TV match. */
nowPlayingRouter.post('/now-playing/meta/episode', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const tmdbId = Number(body.tmdbId);
  const type = body.type === 'tv' ? 'tv' : null;
  const season = Number(body.season);
  const episode = Number(body.episode);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0 || !type) {
    res.status(400).json({ error: 'tmdbId and type=tv required' });
    return;
  }
  if (!(season > 0 && episode > 0)) {
    res.status(400).json({ error: 'season and episode required' });
    return;
  }
  const q = castQueryWithPresence(body);
  const key = castCorrectionKey(q);
  const username = req.user?.username || null;
  setEpisodeOverride(
    key,
    {
      tmdbId,
      type,
      title: typeof body.matchTitle === 'string' ? body.matchTitle : undefined,
      seasonNumber: Math.floor(season),
      episodeNumber: Math.floor(episode),
      contentFingerprint: nativeContentFingerprint({
        title: typeof body.matchTitle === 'string' ? body.matchTitle : q.title,
        seriesTitle: typeof body.matchTitle === 'string' ? body.matchTitle : q.seriesTitle || q.title,
        season: Math.floor(season),
        episode: Math.floor(episode),
        mediaContentId: q.mediaContentId,
        presenceGeneration: q.presenceGeneration,
      }),
      mediaContentId: q.mediaContentId,
    },
    username
  );
  invalidateNowPlayingMetaCache();
  const meta = await resolveNowPlayingMetaNoted({
    ...q,
    season: Math.floor(season),
    episode: Math.floor(episode),
    username,
  });
  const upNext = syncUpNextFromNowPlayingMeta(meta);
  if (username) {
    try {
      recordWatch(username, {
        tmdbId,
        type: 'tv',
        title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Title',
        seasonNumber: Math.floor(season),
        episodeNumber: Math.floor(episode),
        appKey: normalizeAppKey(q.appName) || undefined,
        source: 'override',
      });
      recordAppRecent(username, q.appName, {
        tmdbId,
        type: 'tv',
        title: typeof body.matchTitle === 'string' ? body.matchTitle : meta.title || 'Title',
        posterUrl: meta.posterUrl,
        seasonNumber: Math.floor(season),
        episodeNumber: Math.floor(episode),
        source: 'override',
      });
    } catch {
      /* best-effort */
    }
  }
  res.json({ ok: true, key, meta, upNext });
});

/** Clear dismissals/override and re-enable automatic lookup. */
nowPlayingRouter.post('/now-playing/meta/reset', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const q = castQueryWithPresence(body);
  const key = castCorrectionKey(q);
  const username = req.user?.username || null;
  clearCorrection(key, username);
  invalidateNowPlayingMetaCache();
  const meta = await resolveNowPlayingMetaNoted({
    ...q,
    season: Number(body.season) > 0 ? Number(body.season) : null,
    episode: Number(body.episode) > 0 ? Number(body.episode) : null,
    username,
  });
  res.json({ ok: true, key, meta });
});

nowPlayingRouter.get('/now-playing/sync', (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'auth_required' });
    return;
  }
  res.json({
    revision: getNpChromeRevision(),
    preferredEntityId: getPreferredEntity(username),
  });
});

nowPlayingRouter.get('/now-playing/preferred-entity', (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'auth_required' });
    return;
  }
  res.json({ entityId: getPreferredEntity(username) });
});

nowPlayingRouter.put('/now-playing/preferred-entity', (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'auth_required' });
    return;
  }
  const entityId =
    req.body?.entityId == null || req.body.entityId === ''
      ? null
      : String(req.body.entityId);
  try {
    const store = setPreferredEntity(username, entityId);
    res.json({ ok: true, entityId: store.preferredEntities[username] || null });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

