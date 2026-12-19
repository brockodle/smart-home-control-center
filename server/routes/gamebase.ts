import { Router } from 'express';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, GAMEBASE_PATH, config } from '../config.js';
import { atomicWriteFile } from '../lib/atomicWrite.js';
import { publishLocalChange } from '../lib/dataSync.js';
import { proxyMediaUrl } from '../lib/mediaUrl.js';
import {
  fetchIgdbGameById,
  igdbConfigured,
  searchIgdbGames,
} from '../lib/igdbClient.js';
import {
  getGamebaseRevision,
  notifyGamebaseChanged,
  subscribeGamebase,
} from '../lib/gamebaseSync.js';
import { isGamebaseComingSoon, moveGamebasePriority } from '../lib/gamebasePriority.js';

export const gamebaseRouter = Router();

export type GamebaseItem = {
  id: string;
  igdbId: number | null;
  title: string;
  year?: number | null;
  overview?: string;
  coverUrl?: string | null;
  platforms: string[];
  genres: string[];
  /** Lower number = higher priority (1-based). */
  priority: number;
  completed: boolean;
  /**
   * When true, keep in Games even if release date is still in the future.
   */
  forceQueue?: boolean;
  /**
   * When true, keep in Coming Soon even without a future release date.
   */
  forceComingSoon?: boolean;
  /** ISO date YYYY-MM-DD when known. */
  releaseDate?: string | null;
  /** 1–5 when completed. */
  rating?: number | null;
  /** Hours played when completed. */
  hoursPlayed?: number | null;
  createdAt: string;
  completedAt?: string | null;
};

type Store = { items: GamebaseItem[] };

/** Coming Soon: forced, or future release date (unless forceQueue). */
function isComingSoon(item: GamebaseItem): boolean {
  return isGamebaseComingSoon(item);
}

function ensureStore(): Store {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(GAMEBASE_PATH)) {
    const empty: Store = { items: [] };
    fs.writeFileSync(GAMEBASE_PATH, JSON.stringify(empty, null, 2));
    return empty;
  }
  const store = JSON.parse(fs.readFileSync(GAMEBASE_PATH, 'utf8')) as Store;
  return normalizePriorities(store);
}

/** Dense 1…N per queue: Games, Coming Soon, and Done are independent. */
function normalizePriorities(store: Store): Store {
  const sortGroup = (items: GamebaseItem[]) =>
    [...items].sort((a, b) => {
      const pa = typeof a.priority === 'number' ? a.priority : Number.MAX_SAFE_INTEGER;
      const pb = typeof b.priority === 'number' ? b.priority : Number.MAX_SAFE_INTEGER;
      if (pa !== pb) return pa - pb;
      return String(a.createdAt).localeCompare(String(b.createdAt));
    });

  const mapGroup = (items: GamebaseItem[]) =>
    sortGroup(items).map((item, idx) => ({
      ...item,
      priority: idx + 1,
      platforms: Array.isArray(item.platforms) ? item.platforms : [],
      genres: Array.isArray(item.genres) ? item.genres : [],
    }));

  const incomplete = store.items.filter((i) => !i.completed);
  const games = mapGroup(incomplete.filter((i) => !isComingSoon(i)));
  const coming = mapGroup(incomplete.filter((i) => isComingSoon(i)));
  const completed = mapGroup(store.items.filter((i) => i.completed));
  return { items: [...games, ...coming, ...completed] };
}

/** Reorder only the Games queue — Coming Soon keeps its own priorities. */
function applyOrder(store: Store, orderedIds: string[]): Store {
  const byId = new Map(store.items.map((i) => [i.id, i]));
  const games: GamebaseItem[] = [];
  for (const id of orderedIds) {
    const item = byId.get(id);
    if (item && !item.completed && !isComingSoon(item)) {
      games.push(item);
      byId.delete(id);
    }
  }
  for (const item of store.items) {
    if (!item.completed && !isComingSoon(item) && byId.has(item.id)) {
      games.push(item);
      byId.delete(item.id);
    }
  }
  const renumbered = games.map((item, idx) => ({ ...item, priority: idx + 1 }));
  const byNew = new Map(renumbered.map((i) => [i.id, i]));
  return {
    items: store.items.map((i) => byNew.get(i.id) || i),
  };
}

function saveStore(store: Store) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(GAMEBASE_PATH, JSON.stringify(normalizePriorities(store), null, 2));
  const revision = notifyGamebaseChanged();
  publishLocalChange('gamebase', revision);
}

function withProxiedCover(item: GamebaseItem): GamebaseItem {
  return {
    ...item,
    coverUrl: proxyMediaUrl(item.coverUrl) || item.coverUrl || null,
  };
}

function findItem(id: string): GamebaseItem | null {
  return ensureStore().items.find((i) => i.id === id) || null;
}

gamebaseRouter.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const send = (rev: number) => {
    res.write(`event: gamebase\ndata: ${JSON.stringify({ revision: rev })}\n\n`);
  };
  send(getGamebaseRevision());
  const unsub = subscribeGamebase(send);
  const ping = setInterval(() => {
    res.write(`: ping\n\n`);
  }, 25000);
  req.on('close', () => {
    clearInterval(ping);
    unsub();
  });
});

gamebaseRouter.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ results: [] });
    return;
  }
  if (!igdbConfigured() && !config.igdb.configured) {
    res.status(503).json({ error: 'Set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in .env' });
    return;
  }
  try {
    const results = await searchIgdbGames(q, 16);
    res.json({
      results: results.map((hit) => ({
        ...hit,
        coverUrl: proxyMediaUrl(hit.coverUrl) || hit.coverUrl,
      })),
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

gamebaseRouter.get('/:id/meta', async (req, res) => {
  const item = findItem(String(req.params.id));
  if (!item) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!item.igdbId || (!igdbConfigured() && !config.igdb.configured)) {
    res.json({
      coverUrl: proxyMediaUrl(item.coverUrl) || item.coverUrl || null,
      genres: item.genres || [],
      platforms: item.platforms || [],
      overview: item.overview || null,
      releaseDate: item.releaseDate || null,
    });
    return;
  }
  try {
    const meta = await fetchIgdbGameById(item.igdbId);
    if (!meta) {
      res.json({
        coverUrl: proxyMediaUrl(item.coverUrl) || item.coverUrl || null,
        genres: item.genres || [],
        platforms: item.platforms || [],
        overview: item.overview || null,
        releaseDate: item.releaseDate || null,
      });
      return;
    }
    // Refresh stale store fields quietly.
    const store = ensureStore();
    const idx = store.items.findIndex((i) => i.id === item.id);
    if (idx >= 0) {
      const live = store.items[idx];
      let dirty = false;
      if (meta.overview && meta.overview !== live.overview) {
        live.overview = meta.overview;
        dirty = true;
      }
      if (meta.coverUrl && meta.coverUrl !== live.coverUrl) {
        live.coverUrl = meta.coverUrl;
        dirty = true;
      }
      if (meta.platforms.length) {
        live.platforms = meta.platforms;
        dirty = true;
      }
      if (meta.genres.length) {
        live.genres = meta.genres;
        dirty = true;
      }
      if (meta.releaseDate && meta.releaseDate !== live.releaseDate) {
        live.releaseDate = meta.releaseDate;
        dirty = true;
      }
      if (dirty) saveStore(store);
    }
    res.json({
      coverUrl: proxyMediaUrl(meta.coverUrl) || meta.coverUrl,
      genres: meta.genres,
      platforms: meta.platforms,
      overview: meta.overview || null,
      releaseDate: meta.releaseDate || null,
    });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

gamebaseRouter.get('/', (_req, res) => {
  const store = ensureStore();
  const incomplete = store.items.filter((i) => !i.completed).map(withProxiedCover);
  const comingSoon = incomplete
    .filter((i) => isComingSoon(i))
    .sort((a, b) => {
      const ta = a.releaseDate ? Date.parse(a.releaseDate) : Number.POSITIVE_INFINITY;
      const tb = b.releaseDate ? Date.parse(b.releaseDate) : Number.POSITIVE_INFINITY;
      if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
      return a.title.localeCompare(b.title);
    })
    .map((i) => ({
      ...i,
      nextDate: i.releaseDate || null,
    }));
  const comingIds = new Set(comingSoon.map((i) => i.id));
  const active = incomplete
    .filter((i) => !comingIds.has(i.id))
    .sort((a, b) => a.priority - b.priority);
  const completed = store.items
    .filter((i) => i.completed)
    .sort((a, b) => {
      const ca = a.completedAt || '';
      const cb = b.completedAt || '';
      if (ca !== cb) return cb.localeCompare(ca);
      return a.priority - b.priority;
    })
    .map(withProxiedCover);

  res.json({
    active,
    comingSoon,
    completed,
    revision: getGamebaseRevision(),
    igdbConfigured: igdbConfigured() || config.igdb.configured,
  });
});

gamebaseRouter.post('/', (req, res) => {
  const body = req.body || {};
  if (!body.title) {
    res.status(400).json({ error: 'title required' });
    return;
  }
  const store = ensureStore();
  const igdbId =
    body.igdbId != null && Number.isFinite(Number(body.igdbId)) ? Math.floor(Number(body.igdbId)) : null;
  if (igdbId != null && store.items.some((i) => i.igdbId === igdbId && !i.completed)) {
    res.status(409).json({ error: 'already_in_queue' });
    return;
  }
  const item: GamebaseItem = {
    id: randomUUID(),
    igdbId,
    title: String(body.title),
    year: body.year ?? null,
    overview: body.overview ? String(body.overview).trim() : '',
    coverUrl: body.coverUrl || null,
    platforms: Array.isArray(body.platforms) ? body.platforms.map(String) : [],
    genres: Array.isArray(body.genres) ? body.genres.map(String) : [],
    priority: 0,
    completed: false,
    forceQueue: Boolean(body.forceQueue),
    forceComingSoon: Boolean(body.forceComingSoon) && !Boolean(body.forceQueue),
    releaseDate: body.releaseDate ? String(body.releaseDate).slice(0, 10) : null,
    rating: null,
    hoursPlayed: null,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  store.items = [item, ...store.items];
  saveStore(store);
  const saved = ensureStore().items.find((i) => i.id === item.id)!;
  res.status(201).json(withProxiedCover(saved));
});

gamebaseRouter.put('/reorder', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as string[]) : [];
  if (!ids.length) {
    res.status(400).json({ error: 'ids required' });
    return;
  }
  const store = applyOrder(ensureStore(), ids.map(String));
  saveStore(store);
  res.json({ ok: true, revision: getGamebaseRevision() });
});

gamebaseRouter.patch('/:id', (req, res) => {
  const store = ensureStore();
  const id = String(req.params.id);
  let idx = store.items.findIndex((i) => i.id === id);
  if (idx < 0) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const body = req.body || {};
  let item = store.items[idx]!;

  if (body.priority != null) {
    const n = Math.floor(Number(body.priority));
    if (!Number.isFinite(n) || n < 1) {
      res.status(400).json({ error: 'invalid_priority' });
      return;
    }
    store.items = moveGamebasePriority(store.items, id, n);
    // Re-bind — move clones; writing the pre-move `item` later would restore old priority.
    idx = store.items.findIndex((i) => i.id === id);
    item = store.items[idx]!;
  }

  if (typeof body.forceQueue === 'boolean') {
    item.forceQueue = body.forceQueue;
    if (body.forceQueue) item.forceComingSoon = false;
  }
  if (typeof body.forceComingSoon === 'boolean') {
    item.forceComingSoon = body.forceComingSoon;
    if (body.forceComingSoon) item.forceQueue = false;
  }

  if (body.completed === true) {
    const rating = Number(body.rating);
    const hoursPlayed = Number(body.hoursPlayed);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'rating_required', detail: 'rating must be 1–5' });
      return;
    }
    if (!Number.isFinite(hoursPlayed) || hoursPlayed < 0) {
      res.status(400).json({ error: 'hours_required', detail: 'hoursPlayed must be ≥ 0' });
      return;
    }
    item.completed = true;
    item.rating = Math.round(rating * 10) / 10;
    item.hoursPlayed = Math.round(hoursPlayed * 10) / 10;
    item.completedAt = new Date().toISOString();
  } else if (body.completed === false) {
    item.completed = false;
    item.rating = null;
    item.hoursPlayed = null;
    item.completedAt = null;
  }

  if (body.rating != null && item.completed) {
    const rating = Number(body.rating);
    if (Number.isFinite(rating) && rating >= 1 && rating <= 5) {
      item.rating = Math.round(rating * 10) / 10;
    }
  }
  if (body.hoursPlayed != null && item.completed) {
    const hours = Number(body.hoursPlayed);
    if (Number.isFinite(hours) && hours >= 0) {
      item.hoursPlayed = Math.round(hours * 10) / 10;
    }
  }

  store.items[idx] = item;
  saveStore(store);
  const saved = ensureStore().items.find((i) => i.id === id)!;
  res.json(withProxiedCover(saved));
});

gamebaseRouter.delete('/:id', (req, res) => {
  const store = ensureStore();
  const next = store.items.filter((i) => i.id !== String(req.params.id));
  if (next.length === store.items.length) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  saveStore({ items: next });
  res.json({ ok: true });
});
