import { Router } from 'express';
import { config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import { listAudibleProgress, dismissAudibleProgress } from '../lib/audibleProgressStore.js';
import {
  buildAbsAsinIndex,
  invalidateAbsAsinIndex,
  matchAbsLibraryItem,
} from '../lib/audiobookshelfClient.js';
import { applyStoredAudibleProgressForAsins } from '../lib/audibleProgressSync.js';
import { formatExactTimestamp } from '../lib/audibleProgressLogic.js';
import { parseAudibleAsin } from '../lib/audnexusClient.js';

export const audibleSyncRouter = Router();

function syncBase(): string {
  return config.audibleSync.url.replace(/\/$/, '');
}

audibleSyncRouter.get('/library', async (req, res) => {
  const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
  const qs = refresh ? '' : '?cached=1';
  // Helper-page liberates land in ABS before this refresh — drop the TTL index so
  // Available / Continue filters see new ASINs immediately.
  if (refresh) invalidateAbsAsinIndex();
  const r = await upstreamJson(`${syncBase()}/api/library${qs}`, {}, refresh ? 90000 : 15000);
  if (!r.ok || !r.data) {
    res.status(r.status || 502).json({
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to load Audible library'),
    });
    return;
  }
  const data = r.data as {
    books?: Array<Record<string, unknown>>;
    count?: number;
    refreshed?: boolean;
  };
  const books = (data.books || []).map((b) => ({
    asin: String(b.asin || ''),
    title: String(b.title || 'Untitled'),
    author: String(b.author || ''),
    liberated: Boolean(b.liberated),
    seriesName: typeof b.seriesName === 'string' && b.seriesName ? b.seriesName : null,
    seriesSequence: typeof b.seriesSequence === 'number' ? b.seriesSequence : null,
    subtitle: typeof b.subtitle === 'string' && b.subtitle ? b.subtitle : null,
    description: typeof b.description === 'string' && b.description ? b.description : null,
    genres: Array.isArray(b.genres) ? b.genres.map(String) : [],
    lengthInMinutes: typeof b.lengthInMinutes === 'number' ? b.lengthInMinutes : null,
    narrator: typeof b.narrator === 'string' && b.narrator ? b.narrator : null,
    coverUrl: typeof b.coverUrl === 'string' && b.coverUrl ? b.coverUrl : null,
  }));

  let absAsins = new Set<string>();
  try {
    const index = await buildAbsAsinIndex();
    absAsins = new Set(index.keys());
  } catch {
    /* ABS optional for library listing */
  }

  const available: typeof books = [];
  for (const b of books) {
    if (b.liberated || !b.asin) continue;
    const asin = String(b.asin).trim().toUpperCase();
    if (absAsins.has(asin)) continue;
    try {
      const fuzzy = await matchAbsLibraryItem({
        title: b.title,
        artist: b.author,
        album: b.title,
        durationSec: b.lengthInMinutes != null ? b.lengthInMinutes * 60 : null,
      });
      if (fuzzy && fuzzy.score >= 80) continue;
    } catch {
      /* keep as available if ABS match fails */
    }
    available.push(b);
  }

  res.json({
    books,
    count: data.count ?? books.length,
    refreshed: data.refreshed ?? refresh,
    available,
  });
});

/**
 * Continue-from-Audible: hub-stored progress for titles not yet on the ABS shelf.
 * Hide only when the ASIN is already in the bookshelf index.
 */
audibleSyncRouter.get('/progress', async (_req, res) => {
  const entries = listAudibleProgress();
  let absAsins = new Set<string>();
  try {
    const index = await buildAbsAsinIndex();
    absAsins = new Set(index.keys());
  } catch {
    /* ABS may be down — still return stored entries */
  }

  const continueFromAudible: Array<{
    asin: string;
    title: string;
    author: string;
    coverUrl: string | null;
    currentTimeSec: number;
    durationSec: number | null;
    timestamp: string;
    updatedAt: string;
  }> = [];

  for (const e of entries) {
    const asin = parseAudibleAsin(e.asin) || String(e.asin || '').trim().toUpperCase();
    if (!asin) continue;
    // ASIN on the bookshelf is the only hide. Fuzzy title/duration matches
    // (chapter-only casts, sibling LOTR runtimes) must not bury an undownloaded
    // title that belongs in Continue from Audible.
    if (absAsins.has(asin)) continue;

    continueFromAudible.push({
      asin,
      title: e.title,
      author: e.author,
      coverUrl: e.coverUrl || null,
      currentTimeSec: e.currentTimeSec,
      durationSec: e.durationSec ?? null,
      timestamp: formatExactTimestamp(e.currentTimeSec),
      updatedAt: e.updatedAt,
    });
  }

  res.json({ items: continueFromAudible });
});

/** Remove an inaccurate / unwanted row from Continue-from-Audible. */
audibleSyncRouter.delete('/progress/:asin', async (req, res) => {
  const asin = parseAudibleAsin(req.params.asin) || String(req.params.asin || '').trim();
  if (!asin) {
    res.status(400).json({ error: 'asin required' });
    return;
  }
  const title = typeof req.query.title === 'string' ? req.query.title : null;
  const ok = dismissAudibleProgress(asin, title);
  res.json({ ok, asin: asin.toUpperCase() });
});

audibleSyncRouter.post('/progress/:asin/dismiss', async (req, res) => {
  const asin = parseAudibleAsin(req.params.asin) || String(req.params.asin || '').trim();
  if (!asin) {
    res.status(400).json({ error: 'asin required' });
    return;
  }
  const title =
    typeof req.body?.title === 'string'
      ? req.body.title
      : typeof req.query.title === 'string'
        ? req.query.title
        : null;
  const ok = dismissAudibleProgress(asin, title);
  res.json({ ok, asin: asin.toUpperCase() });
});

audibleSyncRouter.post('/apply-progress', async (req, res) => {
  const asins = Array.isArray(req.body?.asins)
    ? req.body.asins.map(String).map((s: string) => s.trim()).filter(Boolean)
    : typeof req.body?.asin === 'string'
      ? [req.body.asin.trim()].filter(Boolean)
      : [];
  if (!asins.length) {
    res.status(400).json({ error: 'asin or asins required' });
    return;
  }
  try {
    const result = await applyStoredAudibleProgressForAsins(asins);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

audibleSyncRouter.get('/status', async (_req, res) => {
  const r = await upstreamJson(`${syncBase()}/api/status`, {}, 8000);
  if (!r.ok || !r.data) {
    res.status(r.status || 502).json({
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to read sync status'),
    });
    return;
  }
  const data = r.data as {
    job?: {
      running?: boolean;
      kind?: string;
      startedAt?: number | null;
      finishedAt?: number | null;
      code?: number | null;
      ok?: boolean;
      failed?: boolean;
      decryptFailed?: boolean;
      decryptFailedAsins?: string[];
      progress?: { done?: number; total?: number; current?: string; label?: string };
    };
  };
  const job = data.job || {};
  res.json({
    ...data,
    running: Boolean(job.running),
    kind: job.kind || '',
    startedAt: job.startedAt ?? null,
    finishedAt: job.finishedAt ?? null,
    code: job.code ?? null,
    ok: Boolean(job.ok),
    failed: Boolean(job.failed),
    decryptFailed: Boolean(job.decryptFailed),
    decryptFailedAsins: Array.isArray(job.decryptFailedAsins) ? job.decryptFailedAsins : [],
    progress: job.progress || {
      done: 0,
      total: 0,
      current: '',
      label: '',
      succeededAsins: [],
      failedAsins: [],
    },
  });
});

audibleSyncRouter.post('/liberate', async (req, res) => {
  const asins = Array.isArray(req.body?.asins)
    ? req.body.asins.map(String).map((s: string) => s.trim()).filter(Boolean)
    : [];
  const all = Boolean(req.body?.all);
  if (!all && !asins.length) {
    res.status(400).json({ error: 'asins required (or all: true)' });
    return;
  }
  const r = await upstreamJson(
    `${syncBase()}/api/liberate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asins, all }),
    },
    20000
  );
  if (!r.ok) {
    res.status(r.status || 502).json({
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to start liberate'),
      ...(typeof r.data === 'object' && r.data ? r.data : {}),
    });
    return;
  }
  res.json(r.data ?? { ok: true });
});

/** Rescan authenticated Audible accounts via Libation (helper-page /api/scan). */
audibleSyncRouter.post('/scan', async (_req, res) => {
  const r = await upstreamJson(
    `${syncBase()}/api/scan`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    120000
  );
  if (!r.ok) {
    res.status(r.status || 502).json({
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to start Audible scan'),
      ...(typeof r.data === 'object' && r.data ? r.data : {}),
    });
    return;
  }
  res.json(r.data ?? { ok: true });
});

/** Trigger Audiobookshelf library scan(s) (helper-page /api/abs/scan). */
audibleSyncRouter.post('/abs-scan', async (_req, res) => {
  const r = await upstreamJson(
    `${syncBase()}/api/abs/scan`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    120000
  );
  if (!r.ok) {
    res.status(r.status || 502).json({
      error: r.error || (typeof r.text === 'string' ? r.text : 'Failed to start Audiobookshelf scan'),
      ...(typeof r.data === 'object' && r.data ? r.data : {}),
    });
    return;
  }
  invalidateAbsAsinIndex();
  res.json(r.data ?? { ok: true });
});
