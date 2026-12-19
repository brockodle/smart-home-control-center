import type { AndroidTvProviderKey } from './androidTvTypes.js';
import { config } from '../config.js';
import { TtlLruCache } from '../lib/ttlLruCache.js';

const JW_GRAPHQL = 'https://apis.justwatch.com/graphql';
const CACHE_MS = 6 * 60 * 60 * 1000;
const UNWRAP_TIMEOUT_MS = 5000;
const UNWRAP_MAX_HOPS = 6;

export type JustWatchOffer = {
  technicalName: string;
  clearName: string;
  monetizationType: string;
  standardWebURL: string;
};

export type JustWatchTitleOffers = {
  jwId: string;
  tmdbId: number;
  title: string;
  objectType: 'MOVIE' | 'SHOW';
  offers: JustWatchOffer[];
};

type CacheEntry = JustWatchTitleOffers | null;
const titleCache = new TtlLruCache<CacheEntry>({ maxEntries: 100, ttlMs: CACHE_MS });

/** JustWatch `technicalName` values that map to our Android TV provider keys. */
const TECHNICAL_TO_PROVIDER: Array<{ key: AndroidTvProviderKey; names: string[] }> = [
  { key: 'netflix', names: ['netflix', 'netflixbasicwithads'] },
  { key: 'hulu', names: ['hulu'] },
  { key: 'disney_plus', names: ['disneyplus'] },
  {
    key: 'prime_video',
    names: ['amazonprime', 'amazonprimevideo', 'prime', 'amazoninstantvideo', 'primevideo'],
  },
  { key: 'max', names: ['max', 'hbomax'] },
  {
    key: 'paramount_plus',
    names: ['paramountplus', 'paramountpluspremium', 'paramountplusessential', 'paramount+'],
  },
  { key: 'peacock', names: ['peacock', 'peacocktv'] },
  { key: 'apple_tv', names: ['appletvplus', 'appletv'] },
  { key: 'youtube', names: ['youtube', 'youtubetv', 'youtubepremium'] },
];

export function clearJustWatchCache() {
  titleCache.clear();
}

export function providerKeyFromJustWatchTechnical(technicalName: string): AndroidTvProviderKey | null {
  const tech = technicalName.trim().toLowerCase();
  // Avoid channel add-ons masquerading as the primary app (e.g. amazonhbomax, appletvparamountplus).
  if (
    tech.includes('amazon') &&
    (tech.includes('hbo') ||
      tech.includes('max') ||
      tech.includes('disney') ||
      tech.includes('apple') ||
      tech.includes('paramount') ||
      tech.includes('peacock'))
  ) {
    return null;
  }
  if (
    (tech.includes('appletv') || tech.startsWith('apple')) &&
    (tech.includes('paramount') || tech.includes('peacock') || tech.includes('hbo') || tech.includes('max'))
  ) {
    return null;
  }
  if (tech.includes('roku') && tech.includes('paramount')) return null;
  for (const row of TECHNICAL_TO_PROVIDER) {
    if (row.names.includes(tech)) return row.key;
  }
  return null;
}

export function normalizeNetflixUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (!/^(www\.)?netflix\.com$/i.test(u.hostname)) return raw;
    const m = u.pathname.match(/\/(title|watch)\/(\d+)/i);
    if (m) {
      return `https://www.netflix.com/title/${m[2]}`;
    }
  } catch {
    /* keep raw */
  }
  return raw;
}

/** Follow JustWatch click redirects to the real provider URL. */
export async function unwrapOfferUrl(
  raw: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  let current: string;
  try {
    current = new URL(raw).toString();
  } catch {
    return null;
  }

  for (let hop = 0; hop < UNWRAP_MAX_HOPS; hop++) {
    let host: string;
    try {
      host = new URL(current).hostname.toLowerCase();
    } catch {
      return null;
    }
    if (!host.includes('justwatch.com') && !host.includes('click.justwatch')) {
      return current;
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), UNWRAP_TIMEOUT_MS);
    try {
      const res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: ctrl.signal,
        headers: {
          'User-Agent': 'touchscreen-home/1.0',
          Accept: 'text/html,*/*',
        },
      });
      const loc = res.headers.get('location');
      if (loc && res.status >= 300 && res.status < 400) {
        current = new URL(loc, current).toString();
        continue;
      }
      // Some JW click URLs embed the destination in the query.
      try {
        const u = new URL(current);
        const r = u.searchParams.get('r');
        if (r) {
          current = decodeURIComponent(r);
          continue;
        }
      } catch {
        /* ignore */
      }
      if (res.url && res.url !== current) {
        current = res.url;
        continue;
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function mapOffers(
  raw: Array<{
    monetizationType?: string;
    standardWebURL?: string | null;
    package?: { clearName?: string; technicalName?: string } | null;
  }> | null
): JustWatchOffer[] {
  const out: JustWatchOffer[] = [];
  for (const o of raw || []) {
    const url = o.standardWebURL?.trim();
    const technicalName = o.package?.technicalName?.trim();
    if (!url || !technicalName) continue;
    out.push({
      technicalName,
      clearName: o.package?.clearName || technicalName,
      monetizationType: (o.monetizationType || '').toUpperCase(),
      standardWebURL: url,
    });
  }
  return out;
}

async function jwGraphql<T>(
  query: string,
  variables: Record<string, unknown>,
  fetchImpl: typeof fetch
): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetchImpl(JW_GRAPHQL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'touchscreen-home/1.0',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: T; errors?: unknown };
    if (!json.data) return null;
    return json.data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Find a JustWatch title by TMDB id (search by title, match externalIds.tmdbId).
 */
export async function fetchJustWatchTitleOffers(input: {
  tmdbId: number;
  mediaType: 'movie' | 'tv' | 'episode';
  title?: string;
  region?: string;
  fetchImpl?: typeof fetch;
}): Promise<JustWatchTitleOffers | null> {
  const region = (input.region || config.tmdb.watchRegion || 'US').toUpperCase();
  const objectType = input.mediaType === 'movie' ? 'MOVIE' : 'SHOW';
  const cacheKey = `${objectType}:${input.tmdbId}:${region}`;
  const cached = titleCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const fetchImpl = input.fetchImpl || fetch;
  const searchQuery = (input.title || '').trim() || String(input.tmdbId);
  const data = await jwGraphql<{
    popularTitles?: {
      edges?: Array<{
        node?: {
          id?: string;
          objectType?: string;
          content?: {
            title?: string;
            externalIds?: { tmdbId?: string | null };
          };
          offers?: Array<{
            monetizationType?: string;
            standardWebURL?: string | null;
            package?: { clearName?: string; technicalName?: string } | null;
          }>;
        };
      }>;
    };
  }>(
    `query($country: Country! $language: Language! $first: Int! $filter: TitleFilter) {
      popularTitles(country: $country language: $language first: $first filter: $filter) {
        edges {
          node {
            id
            objectType
            content(country: $country language: $language) {
              title
              externalIds { tmdbId }
            }
            offers(country: $country platform: WEB) {
              monetizationType
              package { clearName technicalName }
              standardWebURL
            }
          }
        }
      }
    }`,
    {
      country: region,
      language: 'en',
      first: 12,
      filter: {
        searchQuery,
        objectTypes: [objectType],
      },
    },
    fetchImpl
  );

  const tmdbStr = String(input.tmdbId);
  let match =
    data?.popularTitles?.edges
      ?.map((e) => e.node)
      .find((n) => n && String(n.content?.externalIds?.tmdbId || '') === tmdbStr) || null;

  // Retry without object-type filter if title search missed (remakes / wrong type).
  if (!match && input.title) {
    const data2 = await jwGraphql<typeof data>(
      `query($country: Country! $language: Language! $first: Int! $filter: TitleFilter) {
        popularTitles(country: $country language: $language first: $first filter: $filter) {
          edges {
            node {
              id
              objectType
              content(country: $country language: $language) {
                title
                externalIds { tmdbId }
              }
              offers(country: $country platform: WEB) {
                monetizationType
                package { clearName technicalName }
                standardWebURL
              }
            }
          }
        }
      }`,
      {
        country: region,
        language: 'en',
        first: 12,
        filter: { searchQuery: input.title.trim() },
      },
      fetchImpl
    );
    match =
      data2?.popularTitles?.edges
        ?.map((e) => e.node)
        .find((n) => n && String(n.content?.externalIds?.tmdbId || '') === tmdbStr) || null;
  }

  if (!match?.id) {
    titleCache.set(cacheKey, null);
    return null;
  }

  const result: JustWatchTitleOffers = {
    jwId: match.id,
    tmdbId: input.tmdbId,
    title: match.content?.title || input.title || '',
    objectType: match.objectType === 'MOVIE' ? 'MOVIE' : 'SHOW',
    offers: mapOffers(match.offers || null),
  };
  titleCache.set(cacheKey, result);
  return result;
}

export async function fetchEpisodeOfferUrl(input: {
  showJwId: string;
  seasonNumber: number;
  episodeNumber: number;
  provider: AndroidTvProviderKey;
  region?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const region = (input.region || config.tmdb.watchRegion || 'US').toUpperCase();
  const fetchImpl = input.fetchImpl || fetch;

  const seasonsData = await jwGraphql<{
    node?: {
      seasons?: Array<{
        id?: string;
        content?: { seasonNumber?: number };
      }>;
    };
  }>(
    `query($id: ID! $country: Country! $language: Language!) {
      node(id: $id) {
        ... on Show {
          seasons {
            id
            content(country: $country language: $language) { seasonNumber }
          }
        }
      }
    }`,
    { id: input.showJwId, country: region, language: 'en' },
    fetchImpl
  );

  const season = seasonsData?.node?.seasons?.find(
    (s) => Number(s.content?.seasonNumber) === input.seasonNumber
  );
  if (!season?.id) return null;

  const epsData = await jwGraphql<{
    node?: {
      episodes?: Array<{
        content?: { episodeNumber?: number };
        offers?: Array<{
          monetizationType?: string;
          standardWebURL?: string | null;
          package?: { technicalName?: string; clearName?: string } | null;
        }>;
      }>;
    };
  }>(
    `query($id: ID! $country: Country! $language: Language!) {
      node(id: $id) {
        ... on Season {
          episodes {
            content(country: $country language: $language) { episodeNumber }
            offers(country: $country platform: WEB) {
              monetizationType
              package { clearName technicalName }
              standardWebURL
            }
          }
        }
      }
    }`,
    { id: season.id, country: region, language: 'en' },
    fetchImpl
  );

  const episode = epsData?.node?.episodes?.find(
    (e) => Number(e.content?.episodeNumber) === input.episodeNumber
  );
  if (!episode) return null;

  return pickOfferUrlForProvider(mapOffers(episode.offers || null), input.provider, {
    preferWatch: true,
  });
}

export function pickOfferUrlForProvider(
  offers: JustWatchOffer[],
  provider: AndroidTvProviderKey,
  opts?: { preferWatch?: boolean }
): string | null {
  const matched = offers.filter((o) => {
    if (o.monetizationType && o.monetizationType !== 'FLATRATE') return false;
    return providerKeyFromJustWatchTechnical(o.technicalName) === provider;
  });
  if (!matched.length) return null;

  const scored = matched.map((o) => {
    const url = o.standardWebURL.toLowerCase();
    let score = 0;
    if (opts?.preferWatch && /\/watch\//.test(url)) score += 3;
    if (/\/title\//.test(url)) score += 2;
    if (/\/series\//.test(url) || /\/show\//.test(url) || /\/browse\//.test(url)) score += 1;
    return { url: o.standardWebURL, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.url || null;
}

/**
 * Resolve an allowlisted-ready raw provider URL for a TMDB title (may still need unwrap + sanitize).
 */
export async function resolveJustWatchDeepLink(input: {
  tmdbId: number;
  mediaType: 'movie' | 'tv' | 'episode';
  provider: AndroidTvProviderKey;
  title?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  region?: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  if (input.provider === 'jellyfin') return null;

  const titleOffers = await fetchJustWatchTitleOffers({
    tmdbId: input.tmdbId,
    mediaType: input.mediaType === 'episode' ? 'tv' : input.mediaType,
    title: input.title,
    region: input.region,
    fetchImpl: input.fetchImpl,
  });
  if (!titleOffers) return null;

  const season = input.seasonNumber;
  const episode = input.episodeNumber;
  if (
    titleOffers.objectType === 'SHOW' &&
    season != null &&
    episode != null &&
    season > 0 &&
    episode > 0
  ) {
    const epUrl = await fetchEpisodeOfferUrl({
      showJwId: titleOffers.jwId,
      seasonNumber: season,
      episodeNumber: episode,
      provider: input.provider,
      region: input.region,
      fetchImpl: input.fetchImpl,
    });
    if (epUrl) return epUrl;
  }

  return pickOfferUrlForProvider(titleOffers.offers, input.provider, {
    preferWatch: Boolean(season && episode),
  });
}
