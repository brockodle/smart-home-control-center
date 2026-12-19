import { Router } from 'express';
import { config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import {
  clampImageQuality,
  clampImageWidth,
  optimizeImageBuffer,
} from '../lib/imageOptimize.js';

export const immichRouter = Router();

const headers = () => ({
  'x-api-key': config.immich.apiKey,
  Accept: 'application/json',
});

immichRouter.use((_req, res, next) => {
  if (!config.immich.apiKey) {
    res.status(503).json({ error: 'Set IMMICH_API_KEY in .env' });
    return;
  }
  next();
});

immichRouter.get('/assets/recent', async (_req, res) => {
  const r = await upstreamJson(`${config.immich.url}/api/search/metadata`, {
    method: 'POST',
    headers: { ...headers(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ size: 24, order: 'desc', type: 'IMAGE' }),
  });
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

immichRouter.get('/albums', async (_req, res) => {
  const r = await upstreamJson(`${config.immich.url}/api/albums`, { headers: headers() });
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

immichRouter.get('/albums/:id/assets', async (req, res) => {
  const r = await upstreamJson(
    `${config.immich.url}/api/albums/${encodeURIComponent(req.params.id)}`,
    { headers: headers() }
  );
  if (!r.ok) {
    res.status(r.status).json(r.data ?? { error: r.error || r.text });
    return;
  }
  const album = r.data as { assets?: Array<{ id: string; type?: string }> };
  const assets = (album.assets || [])
    .filter((a) => !a.type || a.type === 'IMAGE')
    .slice(0, 48)
    .map((a) => ({ id: a.id }));
  res.json({ id: req.params.id, assets });
});

immichRouter.get('/assets/:id/thumbnail', async (req, res) => {
  const full = req.query.size === 'fullsize';
  const size = full ? 'fullsize' : 'preview';
  const width = clampImageWidth(req.query.w ?? req.query.width, full ? 800 : 320);
  const quality = clampImageQuality(req.query.q ?? req.query.quality, 72);
  const url = `${config.immich.url}/api/assets/${encodeURIComponent(req.params.id)}/thumbnail?size=${size}`;
  try {
    const upstream = await fetch(url, { headers: headers() });
    if (!upstream.ok) {
      res.status(upstream.status).end();
      return;
    }
    const input = Buffer.from(await upstream.arrayBuffer());
    const optimized = await optimizeImageBuffer(
      input,
      `immich:${req.params.id}:${size}`,
      { width, quality }
    );
    res.setHeader(
      'Content-Type',
      optimized.contentType === 'application/octet-stream'
        ? upstream.headers.get('content-type') || 'image/jpeg'
        : optimized.contentType
    );
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
