import { config } from '../config.js';
import { upstreamJson } from './http.js';
import { normalizeSeriesLabel, parseSeriesOrder } from './audiobookshelfClient.js';

export type AudibleSeriesHint = {
  seriesName: string;
  sequence: number | null;
};

type Cache = {
  at: number;
  byAsin: Map<string, AudibleSeriesHint>;
};

const cache: Cache = { at: 0, byAsin: new Map() };
const CACHE_MS = 60_000;

/**
 * Cached ASIN → series map from audible-sync library export.
 * Used when Audiobookshelf metadata omits series (common for Libation imports).
 */
export async function audibleSeriesByAsin(): Promise<Map<string, AudibleSeriesHint>> {
  if (Date.now() - cache.at < CACHE_MS && cache.byAsin.size) {
    return cache.byAsin;
  }
  const base = config.audibleSync.url.replace(/\/$/, '');
  const r = await upstreamJson(`${base}/api/library?cached=1`, {}, 8000);
  const byAsin = new Map<string, AudibleSeriesHint>();
  if (r.ok && r.data && typeof r.data === 'object') {
    const books = Array.isArray((r.data as { books?: unknown[] }).books)
      ? ((r.data as { books: Array<Record<string, unknown>> }).books)
      : [];
    for (const b of books) {
      const asin = String(b.asin || b.Asin || b.AudibleProductId || '')
        .trim()
        .toUpperCase();
      const seriesName = normalizeSeriesLabel(
        String(b.seriesName || b.SeriesNames || b.SeriesName || b.Series || '')
      );
      if (!asin || !seriesName) continue;
      byAsin.set(asin, {
        seriesName,
        sequence: parseSeriesOrder(
          String(b.seriesSequence ?? b.SeriesOrder ?? b.SeriesSequence ?? '')
        ),
      });
    }
  }
  cache.at = Date.now();
  cache.byAsin = byAsin;
  return byAsin;
}
