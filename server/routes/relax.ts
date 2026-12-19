import { Router } from 'express';
import { listAbsInProgress } from '../lib/audiobookshelfClient.js';
import { itemAuthor, itemTitle } from '../lib/audiobookshelfClient.js';
import { listRelaxPresets } from '../lib/relaxPresets.js';
import {
  getRelaxScope,
  searchRelaxPreset,
  searchRelaxYoutube,
  startRelaxSession,
} from '../lib/relaxOrchestrator.js';
import {
  endRelaxSyncSession,
  getRelaxSyncStatus,
  resyncRelaxSessionNow,
} from '../lib/relaxSyncSession.js';

export const relaxRouter = Router();

relaxRouter.get('/scope', async (_req, res) => {
  try {
    res.json(await getRelaxScope());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

relaxRouter.get('/presets', (_req, res) => {
  res.json({ presets: listRelaxPresets() });
});

relaxRouter.get('/presets/:activity/search', async (req, res) => {
  try {
    const customQ = String(req.query.q || '').trim();
    if (customQ) {
      res.json(await searchRelaxYoutube(customQ));
      return;
    }
    const seed = Number(req.query.seed) || Date.now();
    res.json(await searchRelaxPreset(String(req.params.activity), seed));
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

relaxRouter.get('/audiobooks/in-progress', async (_req, res) => {
  const r = await listAbsInProgress(12);
  if (!r.ok) {
    res.status(r.status || 502).json({ error: r.error || 'Failed to load audiobooks' });
    return;
  }
  res.json({
    items: r.items.map((item) => ({
      id: item.id,
      title: itemTitle(item),
      author: itemAuthor(item),
    })),
  });
});

relaxRouter.post('/start', async (req, res) => {
  try {
    const body = req.body || {};
    const result = await startRelaxSession({
      areaIds: Array.isArray(body.areaIds) ? body.areaIds : undefined,
      floorIds: Array.isArray(body.floorIds) ? body.floorIds : undefined,
      activity: String(body.activity || ''),
      youtubeVideoId: body.youtubeVideoId,
      absItemId: body.absItemId,
      mediaTitle: body.mediaTitle,
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

relaxRouter.get('/sync/active', async (_req, res) => {
  try {
    res.json(await getRelaxSyncStatus());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

relaxRouter.post('/sync/resync', async (_req, res) => {
  try {
    res.json(await resyncRelaxSessionNow());
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

relaxRouter.delete('/sync/active', async (_req, res) => {
  try {
    await endRelaxSyncSession();
    res.json({ ok: true });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
