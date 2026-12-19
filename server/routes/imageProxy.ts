import { Router } from 'express';
import {
  clampImageQuality,
  clampImageWidth,
  optimizeImageBuffer,
} from '../lib/imageOptimize.js';
import { isAllowedImageHost } from '../lib/imageHostAllowlist.js';

export const imageProxyRouter = Router();

imageProxyRouter.get('/', async (req, res) => {
  const raw = String(req.query.url || '');
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    res.status(400).json({ error: 'invalid_url' });
    return;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') {
    res.status(400).json({ error: 'invalid_protocol' });
    return;
  }
  if (!isAllowedImageHost(target.hostname)) {
    res.status(403).json({ error: 'host_not_allowed' });
    return;
  }

  const width = clampImageWidth(req.query.w ?? req.query.width, 320);
  const quality = clampImageQuality(req.query.q ?? req.query.quality, 70);

  try {
    const upstream = await fetch(target.toString(), {
      headers: { Accept: 'image/*,*/*' },
      signal: AbortSignal.timeout(12000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ error: 'upstream_failed' });
      return;
    }
    const input = Buffer.from(await upstream.arrayBuffer());
    const optimized = await optimizeImageBuffer(input, target.toString(), { width, quality });
    res.setHeader('Content-Type', optimized.contentType === 'application/octet-stream'
      ? upstream.headers.get('content-type') || 'image/jpeg'
      : optimized.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
