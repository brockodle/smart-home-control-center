import { Router } from 'express';
import {
  deleteUserWallpaper,
  hubWallpaperMeta,
  readUserWallpaper,
  safeWallpaperUserKey,
  writeUserWallpaper,
} from '../lib/hubWallpaper.js';
import {
  clampImageQuality,
  clampImageWidth,
  optimizeImageBuffer,
} from '../lib/imageOptimize.js';

export const hubWallpaperRouter = Router();

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** Full-bleed hub scene — larger than card art (800) but capped for kiosk/mobile. */
const HUB_IMAGE_MAX_W = 1920;
const HUB_IMAGE_DEFAULT_W = 1280;
const HUB_IMAGE_QUALITY = 78;

hubWallpaperRouter.get('/', (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  res.json(hubWallpaperMeta(username));
});

hubWallpaperRouter.get('/image', async (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const buf = readUserWallpaper(username);
  if (!buf) {
    res.status(404).json({ error: 'No custom wallpaper' });
    return;
  }
  const meta = hubWallpaperMeta(username);
  const width = clampImageWidth(
    req.query.w ?? req.query.width,
    HUB_IMAGE_DEFAULT_W,
    HUB_IMAGE_MAX_W
  );
  const quality = clampImageQuality(req.query.q ?? req.query.quality, HUB_IMAGE_QUALITY);
  const sourceKey = `hub-wallpaper:${safeWallpaperUserKey(username)}:v${meta.updatedAt ?? 0}`;
  try {
    const optimized = await optimizeImageBuffer(buf, sourceKey, {
      width,
      quality,
      maxWidth: HUB_IMAGE_MAX_W,
    });
    res.setHeader(
      'Content-Type',
      optimized.contentType === 'application/octet-stream' ? 'image/webp' : optimized.contentType
    );
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to optimize wallpaper',
    });
  }
});

hubWallpaperRouter.post(
  '/',
  (req, res, next) => {
    expressRawImage(req, res, next);
  },
  async (req, res) => {
    const username = req.user?.username;
    if (!username) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length < 32) {
      res.status(400).json({ error: 'Image body required' });
      return;
    }
    if (body.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Image too large (max 8MB)' });
      return;
    }
    try {
      await writeUserWallpaper(username, body);
      res.json(hubWallpaperMeta(username, Date.now()));
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to process image',
      });
    }
  }
);

hubWallpaperRouter.delete('/', (req, res) => {
  const username = req.user?.username;
  if (!username) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  deleteUserWallpaper(username);
  res.json(hubWallpaperMeta(username));
});

/** Collect raw image bytes without treating them as JSON. */
function expressRawImage(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction
) {
  const type = String(req.headers['content-type'] || '').toLowerCase();
  if (!type.startsWith('image/') && type !== 'application/octet-stream') {
    res.status(415).json({ error: 'Content-Type must be an image/*' });
    return;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  req.on('data', (chunk: Buffer) => {
    total += chunk.length;
    if (total > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: 'Image too large (max 8MB)' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    req.body = Buffer.concat(chunks);
    next();
  });
  req.on('error', (err) => next(err));
}
