import { Router } from 'express';
import { config } from '../config.js';
import { haHeaders } from '../lib/haAuth.js';
import { upstreamJson } from '../lib/http.js';
import {
  absHeaders,
  absStreamUrl,
  audiobookshelfConfigured,
  itemAuthor,
  itemDescription,
  itemGenres,
  itemSeriesName,
  itemSeriesSequence,
  itemTitle,
  listAbsInProgress,
  listAbsLibraries,
  listAbsLibraryItems,
  deleteAbsLibraryItem,
  getAbsMediaProgress,
  resolveTrackForPosition,
  startAbsPlaySession,
  normalizeSeriesLabel,
} from '../lib/audiobookshelfClient.js';
import { audibleSeriesByAsin } from '../lib/audibleSeriesLookup.js';
import {
  closeActiveAbsCast,
  getActiveAbsCast,
  registerAbsCast,
} from '../lib/absCastProgress.js';
import { clampImageWidth, optimizeImageBuffer, sniffImageContentType } from '../lib/imageOptimize.js';
import { amazonImageAtSize, getAudnexusBook } from '../lib/audnexusClient.js';

export const audiobookshelfRouter = Router();

audiobookshelfRouter.use((_req, res, next) => {
  if (!audiobookshelfConfigured()) {
    res.status(503).json({
      error: 'Set AUDIOBOOKSHELF_URL and AUDIOBOOKSHELF_API_KEY in .env',
    });
    return;
  }
  next();
});

audiobookshelfRouter.get('/libraries', async (_req, res) => {
  const r = await listAbsLibraries();
  if (!r.ok) {
    res.status(r.status || 502).json({ error: r.error || 'Failed to list libraries' });
    return;
  }
  const libraries = r.libraries
    .filter((l) => !l.mediaType || l.mediaType === 'book' || l.mediaType === 'podcast')
    .map((l) => ({
      id: l.id,
      name: l.name,
      mediaType: l.mediaType || 'book',
    }));
  res.json({ libraries });
});

audiobookshelfRouter.get('/libraries/:id/items', async (req, res) => {
  const page = Math.max(0, Number(req.query.page) || 0);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 10));
  const r = await listAbsLibraryItems(String(req.params.id), { page, limit });
  if (!r.ok) {
    res.status(r.status || 502).json({ error: r.error || 'Failed to list items' });
    return;
  }
  // Enrich empty ABS series from Audible library (ASIN match) — Libation imports often omit it.
  const audibleSeries = await audibleSeriesByAsin().catch(() => new Map());
  res.json({
    results: r.results.map((item) => {
      const asin = item.media?.metadata?.asin || null;
      let seriesName = itemSeriesName(item);
      let seriesSequence = itemSeriesSequence(item);
      const hint = asin ? audibleSeries.get(String(asin).toUpperCase()) : undefined;
      if ((!seriesName || seriesSequence == null) && hint?.seriesName) {
        if (!seriesName) seriesName = normalizeSeriesLabel(hint.seriesName);
        if (seriesSequence == null && hint.sequence != null) seriesSequence = hint.sequence;
      }
      return {
        id: item.id,
        title: itemTitle(item),
        author: itemAuthor(item),
        mediaType: item.mediaType || 'book',
        year: item.media?.metadata?.publishedYear || null,
        duration: item.media?.duration ?? null,
        asin,
        seriesName,
        seriesSequence,
        description: itemDescription(item),
        genres: itemGenres(item),
      };
    }),
    total: r.total,
    page,
    limit,
  });
});

audiobookshelfRouter.get('/me/in-progress', async (_req, res) => {
  const r = await listAbsInProgress(12);
  if (!r.ok) {
    res.status(r.status || 502).json({ error: r.error || 'Failed to load in-progress' });
    return;
  }
  const items = await Promise.all(
    r.items.map(async (item) => {
      const prog = await getAbsMediaProgress(item.id);
      const p = prog.progress;
      const duration =
        typeof p?.duration === 'number' && p.duration > 0
          ? p.duration
          : item.media?.duration ?? null;
      const currentTime = typeof p?.currentTime === 'number' ? p.currentTime : null;
      const progress =
        typeof p?.progress === 'number'
          ? p.progress
          : duration && currentTime != null
            ? Math.min(1, Math.max(0, currentTime / duration))
            : null;
      return {
        id: item.id,
        title: itemTitle(item),
        author: itemAuthor(item),
        mediaType: item.mediaType || 'book',
        duration,
        currentTime,
        progress,
        isFinished: Boolean(p?.isFinished),
      };
    })
  );
  res.json({ items });
});

audiobookshelfRouter.get('/items/:id/cover', async (req, res) => {
  const width = clampImageWidth(req.query.width, 240);
  const itemId = String(req.params.id);
  const absBase = config.audiobookshelf.url.replace(/\/$/, '');
  const url = `${absBase}/api/items/${encodeURIComponent(itemId)}/cover?width=${width}&raw=1`;
  try {
    const upstream = await fetch(url, {
      headers: { Authorization: `Bearer ${config.audiobookshelf.apiKey}` },
    });
    let input: Buffer | null = null;
    let upstreamType = '';
    let cacheKey = `abs:${itemId}:w${width}`;

    if (upstream.ok) {
      input = Buffer.from(await upstream.arrayBuffer());
      upstreamType = upstream.headers.get('content-type') || '';
    }

    // Missing/empty ABS cover (common after Adrm+ffmpeg liberate) → Audnexus/Amazon by ASIN.
    if (!input?.length) {
      const metaRes = await fetch(`${absBase}/api/items/${encodeURIComponent(itemId)}`, {
        headers: { Authorization: `Bearer ${config.audiobookshelf.apiKey}` },
      });
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as {
          media?: { metadata?: { asin?: string } };
        };
        const asin = String(meta?.media?.metadata?.asin || '')
          .trim()
          .toUpperCase();
        if (asin) {
          const book = await getAudnexusBook(asin);
          const coverUrl =
            amazonImageAtSize(book?.coverUrl, width >= 400 ? 500 : 320) || book?.coverUrl;
          if (coverUrl) {
            const coverRes = await fetch(coverUrl, {
              headers: { 'User-Agent': 'TouchscreenHome/1.0', Accept: 'image/*' },
              signal: AbortSignal.timeout(15000),
            });
            if (coverRes.ok) {
              input = Buffer.from(await coverRes.arrayBuffer());
              upstreamType = coverRes.headers.get('content-type') || 'image/jpeg';
              cacheKey = `abs:${itemId}:asin:${asin}:w${width}`;
            }
          }
        }
      }
    }

    if (!input?.length) {
      res.status(404).end();
      return;
    }

    const optimized = await optimizeImageBuffer(input, cacheKey, { width, quality: 70 });
    const type =
      optimized.contentType === 'application/octet-stream'
        ? upstreamType || sniffImageContentType(input)
        : optimized.contentType;
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Delete a library item. Defaults to hard delete (files + ABS DB).
 * Query: hard=0 for DB-only remove.
 */
audiobookshelfRouter.delete('/items/:id', async (req, res) => {
  const hard =
    req.query.hard !== '0' &&
    req.query.hard !== 'false' &&
    String(req.query.hard || '1') !== 'false';
  const r = await deleteAbsLibraryItem(String(req.params.id), { hard });
  if (!r.ok) {
    res.status(r.status || 502).json({ error: r.error || 'Failed to delete item' });
    return;
  }
  res.json({ ok: true, hard });
});

/**
 * Start ABS session and cast the current track to a Home Assistant media_player.
 * Body: { itemId: string, entityId: string }
 */
audiobookshelfRouter.post('/play', async (req, res) => {
  const itemId = typeof req.body?.itemId === 'string' ? req.body.itemId.trim() : '';
  const entityId = typeof req.body?.entityId === 'string' ? req.body.entityId.trim() : '';
  if (!itemId) {
    res.status(400).json({ error: 'itemId required' });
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

  const sessionRes = await startAbsPlaySession(itemId);
  if (!sessionRes.ok || !sessionRes.session) {
    res.status(sessionRes.status || 502).json({
      error: sessionRes.error || 'Failed to start Audiobookshelf session',
    });
    return;
  }

  const session = sessionRes.session;
  const tracks = session.audioTracks || [];
  const currentTime = Number(session.currentTime ?? session.startTime ?? 0) || 0;
  const resolved = resolveTrackForPosition(tracks, currentTime);
  if (!resolved?.track?.contentUrl) {
    res.status(502).json({ error: 'No playable audio track from Audiobookshelf' });
    return;
  }

  const streamUrl = absStreamUrl(resolved.track.contentUrl);
  const title = session.displayTitle || 'Audiobook';
  const artist = session.displayAuthor || '';

  const play = await upstreamJson(`${config.ha.url}/api/services/media_player/play_media`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({
      entity_id: entityId,
      media_content_id: streamUrl,
      media_content_type: 'music',
      extra: {
        metadata: {
          metadataType: 3,
          title,
          artist,
          images: [
            {
              url: `${config.audiobookshelf.url.replace(/\/$/, '')}/api/items/${encodeURIComponent(itemId)}/cover?width=400&token=${encodeURIComponent(config.audiobookshelf.apiKey)}`,
            },
          ],
        },
      },
    }),
  });

  if (!play.ok) {
    res.status(play.status || 502).json({
      error: play.error || play.text || 'Home Assistant play_media failed',
      sessionId: session.id,
    });
    return;
  }

  // Seek within the track when resuming mid-book (best-effort; some cast targets ignore).
  if (resolved.seekWithinTrack >= 2) {
    await upstreamJson(`${config.ha.url}/api/services/media_player/media_seek`, {
      method: 'POST',
      headers: haHeaders(),
      body: JSON.stringify({
        entity_id: entityId,
        seek_position: resolved.seekWithinTrack,
      }),
    });
  }

  const sessionId = String(session.id || '');
  const trackStart = Number(resolved.track.startOffset) || 0;
  if (sessionId) {
    registerAbsCast({
      sessionId,
      itemId,
      entityId,
      trackStartOffset: trackStart,
      title,
      duration: typeof session.duration === 'number' ? session.duration : null,
      currentTime,
    });
  }

  res.json({
    ok: true,
    entityId,
    itemId,
    sessionId: session.id,
    title,
    artist,
    currentTime,
    seekWithinTrack: resolved.seekWithinTrack,
    progressSync: Boolean(sessionId),
    streamUrl: streamUrl.replace(/token=[^&]+/, 'token=…'),
  });
});

/** Active hub→HA cast session (for progress sync status). */
audiobookshelfRouter.get('/cast', (_req, res) => {
  const cast = getActiveAbsCast();
  res.json({ cast });
});

/** Flush position to ABS and end the hub cast session. */
audiobookshelfRouter.post('/cast/stop', async (_req, res) => {
  const closed = await closeActiveAbsCast('api');
  res.json({ ok: true, closed });
});

/** Proxy status for health without exposing the key. */
audiobookshelfRouter.get('/status', async (_req, res) => {
  const r = await upstreamJson(
    `${config.audiobookshelf.url.replace(/\/$/, '')}/ping`,
    { headers: absHeaders() },
    2500
  );
  res.json({
    ok: r.ok,
    configured: true,
    status: r.status,
  });
});
