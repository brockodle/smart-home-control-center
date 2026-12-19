import { api } from '../lib/api';
import { DetailCache } from '../lib/detailCache';
import { isInteractionPaused } from '../lib/interactionPriority';
import { preloadImages } from '../lib/preloadImages';
import { themeFromPoster, type PosterTheme } from '../lib/posterTheme';

/** Map TMDB/display provider names to backend Android TV registry keys. */
export function providerKeyFromName(name: string): string | null {
  const key = name.trim().toLowerCase();
  const map: Record<string, string> = {
    netflix: 'netflix',
    'disney+': 'disney_plus',
    'disney plus': 'disney_plus',
    disney: 'disney_plus',
    hulu: 'hulu',
    'amazon prime video': 'prime_video',
    'prime video': 'prime_video',
    'amazon video': 'prime_video',
    prime: 'prime_video',
    youtube: 'youtube',
    'youtube tv': 'youtube',
    max: 'max',
    'hbo max': 'max',
    hbomax: 'max',
    'paramount+': 'paramount_plus',
    'paramount plus': 'paramount_plus',
    'paramount plus premium': 'paramount_plus',
    'paramount plus essential': 'paramount_plus',
    paramount: 'paramount_plus',
    peacock: 'peacock',
    'apple tv': 'apple_tv',
    'apple tv+': 'apple_tv',
    'apple tv plus': 'apple_tv',
    apple: 'apple_tv',
    jellyfin: 'jellyfin',
  };
  if (map[key]) return map[key];
  // Fuzzy contains for TMDB names like "Paramount Plus Apple TV Channel"
  if (key.includes('paramount')) return 'paramount_plus';
  if (key.includes('peacock')) return 'peacock';
  if (key.includes('apple tv') || key === 'apple tv+') return 'apple_tv';
  if (key.includes('netflix')) return 'netflix';
  if (key.includes('disney')) return 'disney_plus';
  if (key.includes('hulu')) return 'hulu';
  // Max before amazon/prime — TMDB names like "Max Amazon Channel"
  if (key.includes('max') || key.includes('hbo')) return 'max';
  if (key.includes('prime') || (key.includes('amazon') && key.includes('video'))) return 'prime_video';
  if (key.includes('youtube')) return 'youtube';
  return null;
}
export type UpNextFocus = {
  kind: 'episode' | 'movie';
  source: 'now_playing' | 'last_play' | 'jellyfin' | 'tmdb_new' | 'manual';
  label: string;
  seasonNumber?: number;
  episodeNumber?: number;
  jellyfinId?: string;
  progressPercent?: number;
};

export type UpNextItem = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  tmdbId?: number | null;
  tvdbId?: number | null;
  priority: number;
  watched?: boolean;
  forceQueue?: boolean;
  forceComingSoon?: boolean;
  progress?: { seasonNumber: number; episodeNumber: number } | null;
  focus?: UpNextFocus | null;
  nextDate?: string | null;
  nextDateKind?: 'season' | 'episode' | 'streaming' | 'theatrical' | null;
  datePrecision?: 'day' | 'month' | 'year';
  yearOnly?: number | null;
  /** True when nextDate is the current Pacific calendar day. */
  airsToday?: boolean;
};

export type SearchHit = {
  type: 'movie' | 'tv';
  tmdbId: number | null;
  tvdbId?: number | null;
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  source?: 'tmdb' | 'tvdb' | 'both';
  nextAir?: {
    airDate: string;
    seasonNumber: number;
    episodeNumber: number;
    label: string;
  } | null;
  streaming?: {
    releaseDate: string;
    label: string;
  } | null;
};

export type ProviderEntry = { id: number; name: string; logoUrl: string | null };
export type ProvidersResponse = {
  region: string;
  flatrate: ProviderEntry[];
  rent: ProviderEntry[];
  buy: ProviderEntry[];
  error?: string;
};

export type TitleMeta = {
  logoUrl: string | null;
  genres: string[];
  overview?: string | null;
  nextAir?: {
    airDate: string;
    seasonNumber: number;
    episodeNumber: number;
    label: string;
  } | null;
  streaming?: {
    releaseDate: string;
    label: string;
  } | null;
};

export type JellyfinLookup = {
  inLibrary: boolean;
  jellyfinId: string | null;
  name?: string | null;
};

export type UpNextDetailBundle = {
  providers: ProvidersResponse;
  library: JellyfinLookup;
  theme: PosterTheme | null;
  meta: TitleMeta;
};

export const detailCache = new DetailCache<UpNextDetailBundle>({ maxEntries: 80 });

export const emptyProviders = (): ProvidersResponse => ({
  region: 'US',
  flatrate: [],
  rent: [],
  buy: [],
  error: 'no_tmdb_id',
});

export function emptyMeta(overview?: string | null): TitleMeta {
  return {
    logoUrl: null,
    genres: [],
    overview: overview || null,
    nextAir: null,
    streaming: null,
  };
}

/** API payload only — theme/images are filled later so selection stays snappy. */
export async function fetchUpNextDetail(
  item: UpNextItem,
  source: 'up-next' | 'my-list' = 'up-next'
): Promise<UpNextDetailBundle> {
  const cacheKey = `${source}:${item.id}`;
  return detailCache.getOrFetch(cacheKey, async () => {
    const base = source === 'my-list' ? '/api/my-list' : '/api/up-next';
    const [providers, library, meta] = await Promise.all([
      item.tmdbId
        ? api<ProvidersResponse>(`${base}/${encodeURIComponent(item.id)}/providers`)
        : Promise.resolve(emptyProviders()),
      item.tmdbId || item.tvdbId
        ? api<JellyfinLookup>(
            `/api/jellyfin/lookup?type=${item.type}` +
              (item.tmdbId ? `&tmdbId=${item.tmdbId}` : '') +
              (item.tvdbId ? `&tvdbId=${item.tvdbId}` : '') +
              `&title=${encodeURIComponent(item.title)}`
          ).catch(() => ({ inLibrary: false, jellyfinId: null }))
        : Promise.resolve({ inLibrary: false, jellyfinId: null }),
      item.tmdbId
        ? api<TitleMeta>(`${base}/${encodeURIComponent(item.id)}/meta`).catch(() =>
            emptyMeta(item.overview)
          )
        : Promise.resolve(emptyMeta(item.overview)),
    ]);

    const prev = detailCache.get(cacheKey);
    const bundle: UpNextDetailBundle = {
      providers,
      library,
      theme: prev?.theme ?? null,
      meta,
    };

    // Never block the detail promise on decode — warm cache in the background.
    const providerLogos = [
      ...(providers.flatrate || []),
      ...(providers.rent || []),
      ...(providers.buy || []),
    ].map((p) => p.logoUrl);
    void preloadImages([item.posterUrl, meta.logoUrl], 1800);
    void preloadImages(providerLogos, 2500);
    return bundle;
  });
}

export async function ensureUpNextTheme(
  item: UpNextItem,
  source: 'up-next' | 'my-list' = 'up-next'
): Promise<PosterTheme | null> {
  const cacheKey = `${source}:${item.id}`;
  const cached = detailCache.get(cacheKey);
  if (cached?.theme) return cached.theme;
  if (!item.posterUrl) return null;
  const theme = await themeFromPoster(item.posterUrl).catch(() => null);
  const prev = detailCache.get(cacheKey);
  if (prev) {
    detailCache.set(cacheKey, { ...prev, theme });
  } else {
    detailCache.set(cacheKey, {
      providers: emptyProviders(),
      library: { inLibrary: false, jellyfinId: null },
      theme,
      meta: emptyMeta(item.overview),
    });
  }
  return theme;
}

/** Warm API payloads one-at-a-time on idle — no theme sampling, no poster stampede. */
let prefetchGen = 0;

export function prefetchUpNextDetails(
  items: UpNextItem[],
  preferId?: string,
  source: 'up-next' | 'my-list' = 'up-next'
) {
  const gen = ++prefetchGen;
  const seen = new Set<string>();
  const ordered: UpNextItem[] = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    ordered.push(item);
  }
  if (preferId) {
    ordered.sort((a, b) => Number(b.id === preferId) - Number(a.id === preferId));
  }
  let i = 0;
  const step = () => {
    if (gen !== prefetchGen) return;
    if (isInteractionPaused()) {
      const ric = (window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(() => step(), { timeout: 400 });
      } else {
        window.setTimeout(step, 80);
      }
      return;
    }
    const item = ordered[i++];
    if (!item) return;
    if (detailCache.get(`${source}:${item.id}`) === undefined) {
      void fetchUpNextDetail(item, source).catch(() => undefined);
    } else if (item.posterUrl) {
      void preloadImages([item.posterUrl], 2500);
    }
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => step(), { timeout: 2800 });
    } else {
      window.setTimeout(step, 220);
    }
  };
  step();
}

/** Warm the selected row's immediate neighbors without restarting the whole queue. */
export function prefetchUpNextNeighbors(
  items: UpNextItem[],
  selectedId: string,
  source: 'up-next' | 'my-list' = 'up-next'
) {
  const idx = items.findIndex((i) => i.id === selectedId);
  if (idx < 0) return;
  const neighbors = [items[idx + 1], items[idx - 1]].filter((i): i is UpNextItem => Boolean(i));
  let i = 0;
  const step = () => {
    const item = neighbors[i++];
    if (!item) return;
    if (detailCache.get(`${source}:${item.id}`) === undefined) {
      void fetchUpNextDetail(item, source).catch(() => undefined);
    }
    const ric = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(() => step(), { timeout: 2000 });
    } else {
      window.setTimeout(step, 180);
    }
  };
  step();
}
