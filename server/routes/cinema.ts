import { Router } from 'express';
import { config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import { refreshHomeCinemaNowPlayingFull } from '../lib/homeCinemaNowPlaying.js';

export const cinemaRouter = Router();

cinemaRouter.get('/health', async (_req, res) => {
  const r = await upstreamJson(`${config.cinema.url}/api/health`);
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

cinemaRouter.get('/cast/session', async (_req, res) => {
  const r = await upstreamJson(`${config.cinema.url}/api/cast/session`);
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

/** Synthetic Home Cinema NP entity (live session only; idle card has no stale media). */
cinemaRouter.get('/now-playing', async (_req, res) => {
  try {
    const { entity, feed } = await refreshHomeCinemaNowPlayingFull();
    res.json({ entity, feed });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

cinemaRouter.delete('/cast/session', async (_req, res) => {
  const r = await upstreamJson(`${config.cinema.url}/api/cast/session`, { method: 'DELETE' });
  res.status(r.status).json(r.data ?? { ok: r.ok, error: r.error || r.text });
});

cinemaRouter.get('/cast/config', async (_req, res) => {
  const r = await upstreamJson(`${config.cinema.url}/api/cast/config`);
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

cinemaRouter.get('/now-playing/sessions', async (_req, res) => {
  const r = await upstreamJson(`${config.cinema.url}/api/now-playing/sessions`);
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});
