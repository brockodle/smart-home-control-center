import { Router } from 'express';
import { config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import {
  fetchSeriesEpisodes,
  fetchSeriesSeasons,
  jellyfinHeaders,
  lookupJellyfinByProviders,
} from '../lib/jellyfinItems.js';
import {
  albumTitlesMatch,
  albumYearsCompatible,
  artistNamesMatch,
  dedupeAlbumsByNameYear,
  dedupeTracksByIndexName,
  sortTracks,
} from '../lib/musicArtistMatch.js';
import {
  getActiveJellyfinCastQueue,
  registerJellyfinCastQueue,
  skipJellyfinCastQueue,
  stopJellyfinCastQueueSync,
  type JellyfinCastTrack,
} from '../lib/jellyfinCastQueue.js';
import {
  dispatchJellyfinPlaystateViaHa,
  fetchJellyfinSessions,
  jellyfinSessionRemoteLive,
  runJellyfinSyncPlay,
  sessionNeedsRokuResumeSeek,
  SyncPlayError,
  type SyncPlayMode,
  type SyncPlayTargetIn,
} from '../lib/jellyfinSyncPlay.js';

export const jellyfinRouter = Router();

const headers = () => jellyfinHeaders();

type JellyfinItem = {
  Id: string;
  Name?: string;
  Type?: string;
  ProductionYear?: number;
  ImageTags?: Record<string, string>;
  AlbumArtist?: string;
  AlbumArtists?: Array<{ Id?: string; Name?: string }>;
  ArtistItems?: Array<{ Id?: string; Name?: string }>;
  ChildCount?: number;
  RecursiveItemCount?: number;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  RunTimeTicks?: number;
  Album?: string;
  AlbumId?: string;
};

type JellyfinItemList = { Items?: JellyfinItem[]; TotalRecordCount?: number };

async function jellyfinUserItems(params: URLSearchParams) {
  return upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items?${params}`,
    { headers: headers() }
  );
}

async function resolveMusicViewId(): Promise<string | null> {
  const r = await upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Views`,
    { headers: headers() }
  );
  if (!r.ok) return null;
  const items = Array.isArray((r.data as { Items?: unknown[] })?.Items)
    ? ((r.data as { Items: Array<Record<string, unknown>> }).Items)
    : [];
  for (const v of items) {
    const collectionType = String(v.CollectionType || '').toLowerCase();
    const name = String(v.Name || '');
    const id = String(v.Id || '');
    if (!id) continue;
    if (collectionType === 'music' || /music|audio/i.test(name)) return id;
  }
  return null;
}

async function fetchItemById(id: string): Promise<JellyfinItem | null> {
  const r = await upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items/${encodeURIComponent(id)}`,
    { headers: headers() }
  );
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as JellyfinItem;
}

async function fetchAllPages(
  buildParams: (startIndex: number, limit: number) => URLSearchParams,
  maxItems = 240
): Promise<JellyfinItem[]> {
  const out: JellyfinItem[] = [];
  let start = 0;
  const page = 48;
  while (out.length < maxItems) {
    const r = await jellyfinUserItems(buildParams(start, page));
    if (!r.ok) break;
    const data = (r.data || {}) as JellyfinItemList;
    const batch = Array.isArray(data.Items) ? data.Items : [];
    out.push(...batch);
    const total = typeof data.TotalRecordCount === 'number' ? data.TotalRecordCount : out.length;
    start += batch.length;
    if (!batch.length || start >= total || batch.length < page) break;
  }
  return out.slice(0, maxItems);
}

jellyfinRouter.use((_req, res, next) => {
  if (!config.jellyfin.apiKey) {
    res.status(503).json({ error: 'Set JELLYFIN_API_KEY in .env' });
    return;
  }
  next();
});

jellyfinRouter.get('/sessions', async (_req, res) => {
  const r = await upstreamJson(`${config.jellyfin.url}/Sessions`, { headers: headers() });
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

jellyfinRouter.post('/sessions/:id/Playing/:command', async (req, res) => {
  const allowed = new Set([
    'PlayPause',
    'Pause',
    'Unpause',
    'Stop',
    'NextTrack',
    'PreviousTrack',
    'Seek',
  ]);
  if (!allowed.has(req.params.command)) {
    res.status(400).json({ error: 'invalid_command' });
    return;
  }
  let seekTicks: number | undefined;
  const params = new URLSearchParams();
  if (req.params.command === 'Seek') {
    const ticksRaw =
      req.body?.SeekPositionTicks ??
      req.body?.seekPositionTicks ??
      req.query?.SeekPositionTicks ??
      req.query?.seekPositionTicks;
    const ticks = Number(ticksRaw);
    if (!Number.isFinite(ticks) || ticks < 0) {
      res.status(400).json({ error: 'SeekPositionTicks required' });
      return;
    }
    seekTicks = Math.round(ticks);
    params.set('SeekPositionTicks', String(seekTicks));
  }

  // Android TV / Roku often report SupportsRemoteControl=false (WebSocket down) —
  // Session Playstate returns 204 but the client ignores it. Drive HA instead.
  const sessions = await fetchJellyfinSessions();
  const session = sessions.find((s) => s.Id === req.params.id);
  const remoteLive = jellyfinSessionRemoteLive(session);

  // Rock U Session/HA Seek restarts DirectPlay from 0 — never forward Seek.
  if (req.params.command === 'Seek' && session && sessionNeedsRokuResumeSeek(session)) {
    res.status(409).json({
      ok: false,
      error: 'roku_seek_unsupported',
      message:
        'Rock U cannot seek without restarting playback — sync other devices to the stick instead',
    });
    return;
  }

  if (!remoteLive) {
    const ha = await dispatchJellyfinPlaystateViaHa(req.params.id, req.params.command, seekTicks);
    if (ha.ok) {
      res.json({ ok: true, via: 'ha', entities: ha.entities });
      return;
    }
    res.status(502).json({
      ok: false,
      error: 'remote_control_unavailable',
      message:
        'Jellyfin remote control is offline for this device and no HA media_player fallback worked',
      entities: ha.entities,
    });
    return;
  }

  const qs = params.toString();
  const url = `${config.jellyfin.url}/Sessions/${encodeURIComponent(req.params.id)}/Playing/${req.params.command}${qs ? `?${qs}` : ''}`;
  const r = await upstreamJson(url, { method: 'POST', headers: headers() });
  res.status(r.status === 204 ? 200 : r.status).json(r.data ?? { ok: r.ok, error: r.error || r.text });
});

jellyfinRouter.post('/sessions/:id/playing', async (req, res) => {
  const itemIds = req.body?.itemIds || req.body?.ItemIds;
  if (!Array.isArray(itemIds) || !itemIds.length) {
    res.status(400).json({ error: 'itemIds required' });
    return;
  }
  // Jellyfin binds these from the query string ([FromQuery]), not the JSON body.
  const playCommand = String(req.body?.playCommand || req.body?.PlayCommand || 'PlayNow');
  const params = new URLSearchParams({
    playCommand,
    itemIds: itemIds.map(String).join(','),
  });
  const r = await upstreamJson(
    `${config.jellyfin.url}/Sessions/${encodeURIComponent(req.params.id)}/Playing?${params}`,
    { method: 'POST', headers: headers() }
  );
  res.status(r.status === 204 ? 200 : r.status).json(r.data ?? { ok: r.ok, error: r.error || r.text });
});

/**
 * One-shot Sync Play across Jellyfin sessions.
 * mode=launch_and_align | align_only
 * align_only verifies selected sessions share an item, or auto-detects same-item sessions.
 */
jellyfinRouter.post('/sync-play', async (req, res) => {
  try {
    const body = req.body || {};
    const mode = String(body.mode || '') as SyncPlayMode;
    const targets = Array.isArray(body.targets)
      ? (body.targets as SyncPlayTargetIn[])
      : undefined;
    const result = await runJellyfinSyncPlay({
      mode,
      itemId: typeof body.itemId === 'string' ? body.itemId : undefined,
      targets,
      autoDetect: body.autoDetect !== false,
      targetPositionSec:
        typeof body.targetPositionSec === 'number' ? body.targetPositionSec : undefined,
    });
    res.json(result);
  } catch (err) {
    if (err instanceof SyncPlayError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    res.status(500).json({
      error: 'sync_play_failed',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});

jellyfinRouter.post('/sessions/:id/command', async (req, res) => {
  const name = req.body?.name;
  if (!name) {
    res.status(400).json({ error: 'name required' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Sessions/${encodeURIComponent(req.params.id)}/Command`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ Name: name, Arguments: req.body?.arguments || {} }),
    }
  );
  res.status(r.status === 204 ? 200 : r.status).json(r.data ?? { ok: r.ok, error: r.error || r.text });
});

jellyfinRouter.post('/sessions/:id/volume', async (req, res) => {
  const volume = Number(req.body?.volume);
  if (Number.isNaN(volume)) {
    res.status(400).json({ error: 'volume 0-100 required' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Sessions/${encodeURIComponent(req.params.id)}/Command`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        Name: 'SetVolume',
        Arguments: { Volume: String(Math.max(0, Math.min(100, volume))) },
      }),
    }
  );
  res.status(r.status === 204 ? 200 : r.status).json(r.data ?? { ok: r.ok, error: r.error || r.text });
});

jellyfinRouter.get('/lookup', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const tmdbRaw = req.query.tmdbId != null && String(req.query.tmdbId) !== '' ? Number(req.query.tmdbId) : NaN;
  const tvdbRaw = req.query.tvdbId != null && String(req.query.tvdbId) !== '' ? Number(req.query.tvdbId) : NaN;
  const tmdbId = Number.isFinite(tmdbRaw) ? tmdbRaw : null;
  const tvdbId = Number.isFinite(tvdbRaw) ? tvdbRaw : null;
  const type = String(req.query.type || 'movie') === 'tv' ? 'tv' : 'movie';
  if (!tmdbId && !tvdbId) {
    res.status(400).json({ error: 'tmdbId or tvdbId required' });
    return;
  }

  const match = await lookupJellyfinByProviders({
    type,
    tmdbId,
    tvdbId,
    title: req.query.title ? String(req.query.title) : null,
  });
  if (match) {
    res.json({
      inLibrary: true,
      jellyfinId: match.jellyfinId,
      name: match.name,
      type: match.type,
      providerIds: match.providerIds,
    });
    return;
  }
  res.json({ inLibrary: false, jellyfinId: null });
});

jellyfinRouter.get('/series/:id/seasons', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const seasons = await fetchSeriesSeasons(req.params.id);
  res.json({ seasons });
});

jellyfinRouter.get('/series/:id/episodes', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const season = Number(req.query.season);
  if (!Number.isFinite(season) || season < 1) {
    res.status(400).json({ error: 'season query required' });
    return;
  }
  const episodes = await fetchSeriesEpisodes(req.params.id, season);
  res.json({ episodes });
});

jellyfinRouter.get('/resume', async (_req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items/Resume?Limit=10`,
    { headers: headers() }
  );
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

jellyfinRouter.get('/nextup', async (_req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Shows/NextUp?UserId=${encodeURIComponent(config.jellyfin.userId)}&Limit=10`,
    { headers: headers() }
  );
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

jellyfinRouter.get('/latest', async (_req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items/Latest?Limit=8&IncludeItemTypes=Movie,Episode`,
    { headers: headers() }
  );
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

/** User library views filtered to Movies / TV / Music. */
jellyfinRouter.get('/views', async (_req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const r = await upstreamJson(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Views`,
    { headers: headers() }
  );
  if (!r.ok) {
    res.status(r.status).json(r.data ?? { error: r.error || r.text });
    return;
  }
  const items = Array.isArray((r.data as { Items?: unknown[] })?.Items)
    ? ((r.data as { Items: Array<Record<string, unknown>> }).Items)
    : [];
  const wanted = new Set(['movies', 'tvshows', 'music']);
  const views = items
    .map((v) => {
      const collectionType = String(v.CollectionType || v.CollectionType || '').toLowerCase();
      const name = String(v.Name || '');
      const id = String(v.Id || '');
      let kind: 'movies' | 'tvshows' | 'music' | null = null;
      if (wanted.has(collectionType)) kind = collectionType as 'movies' | 'tvshows' | 'music';
      else if (/movie/i.test(name)) kind = 'movies';
      else if (/tv|show/i.test(name)) kind = 'tvshows';
      else if (/music|audio/i.test(name)) kind = 'music';
      if (!kind || !id) return null;
      return { id, name, kind, collectionType };
    })
    .filter(Boolean);
  res.json({ views });
});

/** Paginated items under a library view (or folder / artist / album). */
jellyfinRouter.get('/library/:viewId/items', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const startIndex = Math.max(0, Number(req.query.startIndex) || 0);
  const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 24));
  const includeItemTypes = typeof req.query.includeItemTypes === 'string'
    ? String(req.query.includeItemTypes)
    : '';
  const recursive = req.query.recursive !== 'false' && req.query.recursive !== '0';
  const sortBy =
    typeof req.query.sortBy === 'string' && req.query.sortBy.trim()
      ? String(req.query.sortBy).trim()
      : 'SortName';
  const params = new URLSearchParams({
    ParentId: String(req.params.viewId),
    Recursive: recursive ? 'true' : 'false',
    SortBy: sortBy,
    SortOrder: 'Ascending',
    StartIndex: String(startIndex),
    Limit: String(limit),
    Fields: 'PrimaryImageAspectRatio,Overview,ProductionYear,UserData,ImageTags,ChildCount,RecursiveItemCount',
  });
  if (includeItemTypes) params.set('IncludeItemTypes', includeItemTypes);
  const nameStartsWith =
    typeof req.query.nameStartsWith === 'string' ? String(req.query.nameStartsWith).trim() : '';
  const nameLessThan =
    typeof req.query.nameLessThan === 'string' ? String(req.query.nameLessThan).trim() : '';
  // Jellyfin letter filters (music A–Z / “#” via NameLessThan=A).
  if (nameStartsWith) params.set('NameStartsWith', nameStartsWith);
  if (nameLessThan) params.set('NameLessThan', nameLessThan);
  const r = await jellyfinUserItems(params);
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

const ALBUM_FIELDS =
  'PrimaryImageAspectRatio,Overview,ProductionYear,UserData,ImageTags,AlbumArtist,AlbumArtists,ArtistItems,ChildCount,RecursiveItemCount';

function sortAlbumsByYearName(items: JellyfinItem[]): JellyfinItem[] {
  return [...items].sort((a, b) => {
    const ya = typeof a.ProductionYear === 'number' ? a.ProductionYear : 0;
    const yb = typeof b.ProductionYear === 'number' ? b.ProductionYear : 0;
    if (ya !== yb) return ya - yb;
    return String(a.Name || '').localeCompare(String(b.Name || ''), undefined, {
      sensitivity: 'base',
    });
  });
}

async function resolveArtistSiblingIds(
  artistId: string,
  artistName: string,
  musicViewId: string | null
): Promise<string[]> {
  const siblingIds = new Set<string>([artistId]);
  if (musicViewId) {
    const first = artistName.replace(/^the\s+/i, '').trim().charAt(0);
    const letterParams = (start: number, pageLimit: number) => {
      const p = new URLSearchParams({
        ParentId: musicViewId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicArtist',
        SortBy: 'SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: 'ImageTags',
      });
      if (/^[A-Za-z]$/.test(first)) p.set('NameStartsWith', first.toUpperCase());
      else p.set('NameLessThan', 'A');
      return p;
    };
    const artists = await fetchAllPages(letterParams, 200);
    for (const a of artists) {
      if (a.Id && artistNamesMatch(artistName, a.Name || '')) siblingIds.add(a.Id);
    }
  }

  {
    const searchParams = (start: number, pageLimit: number) =>
      new URLSearchParams({
        Recursive: 'true',
        IncludeItemTypes: 'MusicArtist',
        SearchTerm: artistName,
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: 'ImageTags',
        ...(musicViewId ? { ParentId: musicViewId } : {}),
      });
    const searched = await fetchAllPages(searchParams, 80);
    for (const a of searched) {
      if (a.Id && artistNamesMatch(artistName, a.Name || '')) siblingIds.add(a.Id);
    }
  }

  return [...siblingIds];
}

async function fetchAlbumsUnderParent(parentId: string): Promise<JellyfinItem[]> {
  return fetchAllPages(
    (start, pageLimit) =>
      new URLSearchParams({
        ParentId: parentId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        SortBy: 'ProductionYear,SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: ALBUM_FIELDS,
      }),
    120
  );
}

async function fetchAlbumsTaggedForIds(
  musicViewId: string,
  ids: string[],
  artistName: string,
  siblingIdSet: Set<string>
): Promise<JellyfinItem[]> {
  if (!ids.length) return [];
  const albumMap = new Map<string, JellyfinItem>();
  const addAlbums = (items: JellyfinItem[]) => {
    for (const item of items) {
      if (!item?.Id || albumMap.has(item.Id)) continue;
      albumMap.set(item.Id, item);
    }
  };

  const idList = ids.join(',');
  const byAlbumArtist = await fetchAllPages(
    (start, pageLimit) =>
      new URLSearchParams({
        ParentId: musicViewId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        AlbumArtistIds: idList,
        SortBy: 'ProductionYear,SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: ALBUM_FIELDS,
      }),
    200
  );
  addAlbums(byAlbumArtist);

  const byArtist = await fetchAllPages(
    (start, pageLimit) =>
      new URLSearchParams({
        ParentId: musicViewId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        ArtistIds: idList,
        SortBy: 'ProductionYear,SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: ALBUM_FIELDS,
      }),
    200
  );
  addAlbums(byArtist);

  const named = await fetchAllPages(
    (start, pageLimit) =>
      new URLSearchParams({
        ParentId: musicViewId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        SearchTerm: artistName,
        SortBy: 'ProductionYear,SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields: ALBUM_FIELDS,
      }),
    120
  );
  addAlbums(
    named.filter((album) => {
      const albumArtist = album.AlbumArtist || '';
      if (artistNamesMatch(artistName, albumArtist)) return true;
      const people = [...(album.AlbumArtists || []), ...(album.ArtistItems || [])];
      return people.some(
        (p) =>
          (p.Id && siblingIdSet.has(p.Id)) || artistNamesMatch(artistName, p.Name || '')
      );
    })
  );

  return [...albumMap.values()];
}

/**
 * Albums for an artist, merging Jellyfin duplicate MusicArtist rows that
 * slightly fuzzy-match the same person (albums often hang off sibling IDs).
 *
 * Progressive scopes (for client one-at-a-time reveal):
 * - children: albums under ParentId=artistId
 * - tagged: library albums tagged to artistId (+ name search)
 * - siblings: resolve fuzzy-matched MusicArtist IDs only
 * - for: children+tagged for ?forId= (one sibling at a time)
 * - all (default): full merge, then page with startIndex/limit
 */
jellyfinRouter.get('/music/artists/:artistId/albums', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const artistId = String(req.params.artistId || '').trim();
  if (!artistId) {
    res.status(400).json({ error: 'artistId required' });
    return;
  }
  const startIndex = Math.max(0, Number(req.query.startIndex) || 0);
  const scopeRaw = typeof req.query.scope === 'string' ? req.query.scope.trim() : 'all';
  const scope = (
    ['children', 'tagged', 'siblings', 'for', 'all'].includes(scopeRaw) ? scopeRaw : 'all'
  ) as 'children' | 'tagged' | 'siblings' | 'for' | 'all';
  const limitCap = scope === 'all' ? 240 : 48;
  const limit = Math.min(limitCap, Math.max(1, Number(req.query.limit) || 24));
  const forId =
    typeof req.query.forId === 'string' ? String(req.query.forId).trim() : '';

  let artistName =
    typeof req.query.name === 'string' ? String(req.query.name).trim() : '';
  if (!artistName || artistName === 'Artist') {
    const item = await fetchItemById(artistId);
    artistName = (item?.Name || '').trim() || artistName;
  }
  if (!artistName) {
    res.status(404).json({ error: 'Artist not found' });
    return;
  }

  const musicViewId = await resolveMusicViewId();

  if (scope === 'siblings') {
    const siblingIds = await resolveArtistSiblingIds(artistId, artistName, musicViewId);
    res.json({
      Items: [],
      TotalRecordCount: 0,
      StartIndex: 0,
      ArtistIds: siblingIds,
      ArtistName: artistName,
    });
    return;
  }

  if (scope === 'children') {
    const items = sortAlbumsByYearName(
      dedupeAlbumsByNameYear(await fetchAlbumsUnderParent(artistId))
    );
    res.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
      ArtistIds: [artistId],
      ArtistName: artistName,
    });
    return;
  }

  if (scope === 'tagged') {
    const items = musicViewId
      ? sortAlbumsByYearName(
          dedupeAlbumsByNameYear(
            await fetchAlbumsTaggedForIds(musicViewId, [artistId], artistName, new Set([artistId]))
          )
        )
      : [];
    res.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
      ArtistIds: [artistId],
      ArtistName: artistName,
    });
    return;
  }

  if (scope === 'for') {
    const targetId = forId || artistId;
    const albumMap = new Map<string, JellyfinItem>();
    for (const item of await fetchAlbumsUnderParent(targetId)) {
      if (item?.Id && !albumMap.has(item.Id)) albumMap.set(item.Id, item);
    }
    if (musicViewId) {
      for (const item of await fetchAlbumsTaggedForIds(
        musicViewId,
        [targetId],
        artistName,
        new Set([targetId, artistId])
      )) {
        if (item?.Id && !albumMap.has(item.Id)) albumMap.set(item.Id, item);
      }
    }
    const items = sortAlbumsByYearName(dedupeAlbumsByNameYear([...albumMap.values()]));
    res.json({
      Items: items,
      TotalRecordCount: items.length,
      StartIndex: 0,
      ArtistIds: [targetId],
      ArtistName: artistName,
    });
    return;
  }

  const siblingIds = await resolveArtistSiblingIds(artistId, artistName, musicViewId);
  const siblingIdSet = new Set(siblingIds);
  const albumMap = new Map<string, JellyfinItem>();
  const addAlbums = (items: JellyfinItem[]) => {
    for (const item of items) {
      if (!item?.Id || albumMap.has(item.Id)) continue;
      albumMap.set(item.Id, item);
    }
  };

  await Promise.all(siblingIds.map(async (id) => addAlbums(await fetchAlbumsUnderParent(id))));

  if (musicViewId && siblingIds.length) {
    addAlbums(await fetchAlbumsTaggedForIds(musicViewId, siblingIds, artistName, siblingIdSet));
  }

  const merged = sortAlbumsByYearName(dedupeAlbumsByNameYear([...albumMap.values()]));
  const page = merged.slice(startIndex, startIndex + limit);
  res.json({
    Items: page,
    TotalRecordCount: merged.length,
    StartIndex: startIndex,
    ArtistIds: siblingIds,
    ArtistName: artistName,
  });
});

/**
 * Tracks for an album, merging Jellyfin duplicate MusicAlbum rows that
 * slightly fuzzy-match the same release (sparse siblings often only hold 1 track).
 */
jellyfinRouter.get('/music/albums/:albumId/tracks', async (req, res) => {
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }
  const albumId = String(req.params.albumId || '').trim();
  if (!albumId) {
    res.status(400).json({ error: 'albumId required' });
    return;
  }
  const startIndex = Math.max(0, Number(req.query.startIndex) || 0);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 48));
  let albumName =
    typeof req.query.name === 'string' ? String(req.query.name).trim() : '';
  let artistName =
    typeof req.query.artistName === 'string' ? String(req.query.artistName).trim() : '';
  let year =
    typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year)
      ? Number(req.query.year)
      : 0;

  const seed = await fetchItemById(albumId);
  if (!albumName || albumName === 'Album') {
    albumName = (seed?.Name || '').trim() || albumName;
  }
  if (!artistName || artistName === 'Artist') {
    artistName =
      (seed?.AlbumArtist || seed?.AlbumArtists?.[0]?.Name || '').trim() || artistName;
  }
  if (!year && typeof seed?.ProductionYear === 'number') {
    year = seed.ProductionYear;
  }
  if (!albumName) {
    res.status(404).json({ error: 'Album not found' });
    return;
  }

  const musicViewId = await resolveMusicViewId();
  const siblingAlbumIds = new Set<string>([albumId]);

  const considerAlbum = (album: JellyfinItem) => {
    if (!album?.Id) return;
    if (!albumTitlesMatch(albumName, album.Name || '')) return;
    if (!albumYearsCompatible(year || undefined, album.ProductionYear)) return;
    if (artistName) {
      const albumArtist = album.AlbumArtist || '';
      const people = [...(album.AlbumArtists || []), ...(album.ArtistItems || [])];
      const hasArtistMeta = Boolean(albumArtist || people.length);
      if (hasArtistMeta) {
        const artistOk =
          artistNamesMatch(artistName, albumArtist) ||
          people.some((p) => artistNamesMatch(artistName, p.Name || ''));
        if (!artistOk) return;
      }
    }
    siblingAlbumIds.add(album.Id);
  };

  if (musicViewId) {
    const searchParams = (start: number, pageLimit: number) =>
      new URLSearchParams({
        ParentId: musicViewId,
        Recursive: 'true',
        IncludeItemTypes: 'MusicAlbum',
        SearchTerm: albumName,
        SortBy: 'SortName',
        SortOrder: 'Ascending',
        StartIndex: String(start),
        Limit: String(pageLimit),
        Fields:
          'ProductionYear,ImageTags,AlbumArtist,AlbumArtists,ArtistItems,ChildCount,RecursiveItemCount',
      });
    const found = await fetchAllPages(searchParams, 120);
    for (const album of found) considerAlbum(album);
  }

  const trackFields =
    'PrimaryImageAspectRatio,Overview,ProductionYear,UserData,ImageTags,IndexNumber,ParentIndexNumber,RunTimeTicks,Album,AlbumId';
  const trackMap = new Map<string, JellyfinItem>();
  const addTracks = (items: JellyfinItem[]) => {
    for (const item of items) {
      if (!item?.Id) continue;
      if (!trackMap.has(item.Id)) trackMap.set(item.Id, item);
    }
  };

  await Promise.all(
    [...siblingAlbumIds].map(async (id) => {
      const items = await fetchAllPages(
        (start, pageLimit) =>
          new URLSearchParams({
            ParentId: id,
            Recursive: 'true',
            IncludeItemTypes: 'Audio',
            SortBy: 'ParentIndexNumber,IndexNumber,SortName',
            SortOrder: 'Ascending',
            StartIndex: String(start),
            Limit: String(pageLimit),
            Fields: trackFields,
          }),
        200
      );
      addTracks(items);
    })
  );

  // AlbumIds filter + name search catch tracks linked to sibling albums.
  if (musicViewId && siblingAlbumIds.size) {
    const ids = [...siblingAlbumIds].join(',');
    const byAlbumIds = await fetchAllPages(
      (start, pageLimit) =>
        new URLSearchParams({
          ParentId: musicViewId,
          Recursive: 'true',
          IncludeItemTypes: 'Audio',
          AlbumIds: ids,
          SortBy: 'ParentIndexNumber,IndexNumber,SortName',
          SortOrder: 'Ascending',
          StartIndex: String(start),
          Limit: String(pageLimit),
          Fields: trackFields,
        }),
      300
    );
    addTracks(byAlbumIds);
  }

  if (musicViewId) {
    const named = await fetchAllPages(
      (start, pageLimit) =>
        new URLSearchParams({
          ParentId: musicViewId,
          Recursive: 'true',
          IncludeItemTypes: 'Audio',
          SearchTerm: albumName,
          SortBy: 'ParentIndexNumber,IndexNumber,SortName',
          SortOrder: 'Ascending',
          StartIndex: String(start),
          Limit: String(pageLimit),
          Fields: trackFields,
        }),
      200
    );
    addTracks(
      named.filter((track) => {
        if (track.AlbumId && siblingAlbumIds.has(track.AlbumId)) return true;
        if (albumTitlesMatch(albumName, track.Album || '')) return true;
        return false;
      })
    );
  }

  const merged = sortTracks(dedupeTracksByIndexName([...trackMap.values()]));
  const page = merged.slice(startIndex, startIndex + limit);
  res.json({
    Items: page,
    TotalRecordCount: merged.length,
    StartIndex: startIndex,
    AlbumIds: [...siblingAlbumIds],
    AlbumName: albumName,
    ArtistName: artistName || null,
    ProductionYear: year || null,
  });
});

/**
 * Cast Jellyfin audio to any HA media_player (speakers, Nest hubs, TVs).
 * Registers a multi-track queue so Play album advances track-to-track.
 */
jellyfinRouter.post('/cast', async (req, res) => {
  const entityId = typeof req.body?.entityId === 'string' ? req.body.entityId.trim() : '';
  const rawIds = req.body?.itemIds || req.body?.ItemIds || req.body?.itemId;
  const itemIds = Array.isArray(rawIds)
    ? rawIds.map(String).filter(Boolean)
    : typeof rawIds === 'string' && rawIds.trim()
      ? [rawIds.trim()]
      : [];
  if (!itemIds.length) {
    res.status(400).json({ error: 'itemIds required' });
    return;
  }
  if (!entityId || !entityId.startsWith('media_player.')) {
    res.status(400).json({ error: 'entityId (media_player.*) required' });
    return;
  }
  if (!config.ha.token) {
    res.status(503).json({ error: 'Set HA_TOKEN in .env to cast to speakers' });
    return;
  }
  if (!config.jellyfin.userId) {
    res.status(503).json({ error: 'Set JELLYFIN_USER_ID in .env' });
    return;
  }

  const tracks: JellyfinCastTrack[] = [];
  const seen = new Set<string>();

  const pushAudio = (item: JellyfinItem, coverFallback?: string) => {
    if (!item.Id || seen.has(item.Id)) return;
    seen.add(item.Id);
    const ticks = Number(item.RunTimeTicks || 0);
    tracks.push({
      itemId: item.Id,
      title: item.Name || 'Track',
      artist:
        item.AlbumArtist ||
        item.AlbumArtists?.[0]?.Name ||
        item.ArtistItems?.[0]?.Name ||
        '',
      coverItemId: item.AlbumId || coverFallback || item.Id,
      durationSec: ticks > 0 ? ticks / 10_000_000 : null,
    });
  };

  for (const id of itemIds) {
    const item = await fetchItemById(id);
    if (!item?.Id) continue;
    const type = String(item.Type || '');
    if (type === 'Audio') {
      pushAudio(item);
      continue;
    }
    if (type === 'MusicAlbum' || type === 'MusicArtist') {
      const params = new URLSearchParams({
        ParentId: item.Id,
        IncludeItemTypes: 'Audio',
        Recursive: 'true',
        SortBy: 'ParentIndexNumber,IndexNumber,SortName',
        SortOrder: 'Ascending',
        Limit: '200',
        Fields: 'AlbumId,AlbumArtist,ArtistItems,RunTimeTicks',
      });
      const r = await jellyfinUserItems(params);
      const kids = Array.isArray((r.data as JellyfinItemList)?.Items)
        ? (r.data as JellyfinItemList).Items!
        : [];
      for (const child of kids) pushAudio(child, item.Id);
    }
  }

  if (!tracks.length) {
    res.status(400).json({
      error: 'No playable audio track found (cast is for Jellyfin music only)',
    });
    return;
  }

  const albumTitle =
    typeof req.body?.albumTitle === 'string'
      ? req.body.albumTitle.trim()
      : typeof req.body?.title === 'string'
        ? req.body.title.trim()
        : '';

  const queued = await registerJellyfinCastQueue({
    entityId,
    tracks,
    albumTitle: albumTitle || null,
  });
  if (!queued.ok) {
    res.status(queued.status || 502).json({
      error: queued.error || 'Home Assistant play_media failed',
    });
    return;
  }

  const first = tracks[queued.index]!;
  res.json({
    ok: true,
    entityId,
    itemId: first.itemId,
    title: first.title,
    artist: first.artist,
    albumTitle: albumTitle || null,
    trackCount: tracks.length,
    queueIndex: queued.index,
    queue: getActiveJellyfinCastQueue(),
  });
});

/** Active hub→HA music queue (Play album). */
jellyfinRouter.get('/cast', (_req, res) => {
  res.json({ queue: getActiveJellyfinCastQueue() });
});

/** Jump to a track in the active cast queue. */
jellyfinRouter.post('/cast/skip', async (req, res) => {
  const index = Number(req.body?.index);
  const result = await skipJellyfinCastQueue(index);
  if (!result.ok) {
    res.status(result.error === 'no_queue' ? 404 : 400).json({
      error: result.error || 'skip_failed',
      queue: result.queue,
    });
    return;
  }
  res.json({ ok: true, queue: result.queue });
});

/** Stop hub→HA music queue (Play album) without requiring HA round-trip. */
jellyfinRouter.post('/cast/stop', (_req, res) => {
  stopJellyfinCastQueueSync();
  res.json({ ok: true, queue: null });
});

jellyfinRouter.get('/items/:id/image', async (req, res) => {
  const maxWidthRaw = Number(req.query.maxWidth ?? req.query.w);
  const maxHeightRaw = Number(req.query.maxHeight);
  const maxWidth = Number.isFinite(maxWidthRaw)
    ? Math.min(800, Math.max(80, Math.round(maxWidthRaw)))
    : null;
  const maxHeight = Number.isFinite(maxHeightRaw)
    ? Math.min(800, Math.max(80, Math.round(maxHeightRaw)))
    : null;
  // Prefer maxWidth (matches CSS/srcset width descriptors). Fall back to maxHeight, then 320.
  const quality = Math.min(95, Math.max(40, Number(req.query.quality) || 80));
  const qs = new URLSearchParams({ quality: String(quality) });
  if (maxWidth != null) qs.set('maxWidth', String(maxWidth));
  else qs.set('maxHeight', String(maxHeight ?? 320));
  const url = `${config.jellyfin.url}/Items/${encodeURIComponent(req.params.id)}/Images/Primary?${qs}`;
  try {
    const upstream = await fetch(url, { headers: jellyfinHeaders() });
    if (!upstream.ok) {
      res.status(upstream.status).end();
      return;
    }
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
