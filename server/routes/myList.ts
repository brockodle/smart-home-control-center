import { Router } from 'express';
import { config } from '../config.js';
import { proxyMediaUrl } from '../lib/mediaUrl.js';
import {
  addMyListItem,
  getMyListItem,
  listMyListItems,
  patchMyListItem,
  promoteMyListItem,
  removeMyListItem,
  reorderMyList,
} from '../lib/myList.js';
import { createUpNextItem } from './upNext.js';

export const myListRouter = Router();

function usernameOf(req: { user?: { username?: string } }): string | null {
  const name = req.user?.username?.trim();
  return name || null;
}

myListRouter.get('/', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  res.json({ items: listMyListItems(username) });
});

myListRouter.post('/', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const body = req.body || {};
  if (!body.title || !body.type) {
    res.status(400).json({ error: 'title and type required' });
    return;
  }
  const result = addMyListItem(username, {
    type: body.type === 'tv' ? 'tv' : 'movie',
    title: String(body.title),
    year: body.year ?? null,
    overview: body.overview ? String(body.overview).trim() : '',
    posterUrl: body.posterUrl || null,
    tmdbId: body.tmdbId ?? null,
    tvdbId: body.tvdbId ?? null,
  });
  res.status(result.duplicate ? 200 : 201).json(result.item);
});

myListRouter.put('/reorder', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : [];
  if (!ids.length) {
    res.status(400).json({ error: 'ids array required' });
    return;
  }
  res.json({ items: reorderMyList(username, ids) });
});

myListRouter.patch('/:id', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const patch: { priority?: number } = {};
  if (typeof req.body?.priority === 'number') patch.priority = req.body.priority;
  const item = patchMyListItem(username, String(req.params.id), patch);
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json(item);
});

myListRouter.delete('/:id', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  if (!removeMyListItem(username, String(req.params.id))) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.json({ ok: true });
});

myListRouter.post('/:id/promote', (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const result = promoteMyListItem(username, String(req.params.id), createUpNextItem);
  if (!result) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.status(201).json({
    upNextId: result.upNext.id,
    removedId: result.removedId,
    upNext: result.upNext,
  });
});

/** TMDB watch providers for a My List row (same shape as Up Next). */
myListRouter.get('/:id/providers', async (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const item = getMyListItem(username, String(req.params.id));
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

  try {
    const headers: HeadersInit = config.tmdb.accessToken
      ? { Authorization: `Bearer ${config.tmdb.accessToken}`, Accept: 'application/json' }
      : { Accept: 'application/json' };
    const pathSeg = item.type === 'tv' ? `/tv/${item.tmdbId}/watch/providers` : `/movie/${item.tmdbId}/watch/providers`;
    const u = new URL(`https://api.themoviedb.org/3${pathSeg}`);
    if (!config.tmdb.accessToken && config.tmdb.apiKey) {
      u.searchParams.set('api_key', config.tmdb.apiKey);
    }
    const r = await fetch(u.toString(), { headers });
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
    const region = config.tmdb.watchRegion || 'US';
    const block = data.results?.[region] || {};
    const map = (
      list: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }> | undefined
    ) =>
      (list || []).map((p) => ({
        id: p.provider_id,
        name: p.provider_name,
        logoUrl: p.logo_path
          ? proxyMediaUrl(`https://image.tmdb.org/t/p/w92${p.logo_path}`)
          : null,
      }));
    res.json({
      region,
      flatrate: map(block.flatrate),
      rent: map(block.rent),
      buy: map(block.buy),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

myListRouter.get('/:id/meta', async (req, res) => {
  const username = usernameOf(req);
  if (!username) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) {
    res.status(503).json({ error: 'Set TMDB credentials in .env' });
    return;
  }
  const item = getMyListItem(username, String(req.params.id));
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

  try {
    const headers: HeadersInit = config.tmdb.accessToken
      ? { Authorization: `Bearer ${config.tmdb.accessToken}`, Accept: 'application/json' }
      : { Accept: 'application/json' };
    const kind = item.type === 'tv' ? 'tv' : 'movie';
    const u = new URL(`https://api.themoviedb.org/3/${kind}/${item.tmdbId}`);
    u.searchParams.set('append_to_response', item.type === 'movie' ? 'images,release_dates' : 'images');
    u.searchParams.set('include_image_language', 'en,null');
    if (!config.tmdb.accessToken && config.tmdb.apiKey) {
      u.searchParams.set('api_key', config.tmdb.apiKey);
    }
    const r = await fetch(u.toString(), { headers });
    const data = (await r.json()) as {
      overview?: string;
      genres?: Array<{ name?: string }>;
      images?: {
        logos?: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }>;
      };
      next_episode_to_air?: {
        air_date?: string;
        episode_number?: number;
        season_number?: number;
      } | null;
    };
    if (!r.ok) {
      res.status(r.status).json({ error: 'tmdb_meta_failed', detail: data });
      return;
    }
    const logos = data.images?.logos || [];
    const preferred =
      logos.find((l) => l.iso_639_1 === 'en') ||
      logos.find((l) => !l.iso_639_1) ||
      logos[0];
    const logoPath = preferred?.file_path;
    res.json({
      logoUrl: logoPath
        ? proxyMediaUrl(`https://image.tmdb.org/t/p/w500${logoPath}`)
        : null,
      genres: (data.genres || []).map((g) => g.name).filter(Boolean),
      overview: (data.overview || '').trim() || item.overview || null,
      nextAir: data.next_episode_to_air
        ? {
            airDate: data.next_episode_to_air.air_date || null,
            seasonNumber: data.next_episode_to_air.season_number ?? null,
            episodeNumber: data.next_episode_to_air.episode_number ?? null,
          }
        : null,
      streaming: null,
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
