import { config } from '../config.js';
import { proxyMediaUrl } from './mediaUrl.js';
import { tmdbHeaders, tmdbUrl } from './tmdbClient.js';
import { TtlLruCache } from './ttlLruCache.js';

export type ProviderEntry = { id: number; name: string; logoUrl: string | null };
export type ProvidersPayload = {
  region: string;
  flatrate: ProviderEntry[];
  rent: ProviderEntry[];
  buy: ProviderEntry[];
};

export const PROVIDER_CACHE_MS = 6 * 60 * 60 * 1000;
export const UP_NEXT_CACHE_MAX = 150;
export const providerCache = new TtlLruCache<ProvidersPayload>({
  maxEntries: UP_NEXT_CACHE_MAX,
  ttlMs: PROVIDER_CACHE_MS,
});

export function mapProviders(
  list: Array<{ provider_id: number; provider_name: string; logo_path?: string | null }> | undefined
): ProviderEntry[] {
  return (list || []).map((p) => ({
    id: p.provider_id,
    name: p.provider_name,
    logoUrl: proxyMediaUrl(p.logo_path ? `https://image.tmdb.org/t/p/w92${p.logo_path}` : null),
  }));
}
export type NextAirInfo = {
  airDate: string;
  seasonNumber: number;
  episodeNumber: number;
  /** Human label, e.g. "Season 4 · 2026-08-05" or "S3E4 · 2026-08-12" */
  label: string;
};

export type StreamingInfo = {
  releaseDate: string;
  /** e.g. "Streaming · 2026-08-05" */
  label: string;
};

export type TitleMeta = {
  logoUrl: string | null;
  genres: string[];
  overview?: string | null;
  nextAir?: NextAirInfo | null;
  streaming?: StreamingInfo | null;
};

export const META_CACHE_MS = 6 * 60 * 60 * 1000;
export const metaCache = new TtlLruCache<TitleMeta>({ maxEntries: UP_NEXT_CACHE_MAX, ttlMs: META_CACHE_MS });

export const NEXT_AIR_CACHE_MS = 6 * 60 * 60 * 1000;
export const nextAirCache = new TtlLruCache<NextAirInfo | null, number>({
  maxEntries: UP_NEXT_CACHE_MAX,
  ttlMs: NEXT_AIR_CACHE_MS,
});
export const streamingCache = new TtlLruCache<StreamingInfo | null, number>({
  maxEntries: UP_NEXT_CACHE_MAX,
  ttlMs: NEXT_AIR_CACHE_MS,
});

/** Shared TMDB TV detail payload (schedule + new-episode candidate). */
export type TmdbTvDetailPayload = {
  next_episode_to_air?: {
    air_date?: string;
    episode_number?: number;
    season_number?: number;
    name?: string | null;
  } | null;
  seasons?: Array<{
    season_number?: number;
    air_date?: string | null;
    episode_count?: number;
  }>;
};
export const TV_DETAIL_CACHE_MS = 30 * 60 * 1000;
export const tvDetailCache = new TtlLruCache<TmdbTvDetailPayload | null, number>({
  maxEntries: UP_NEXT_CACHE_MAX,
  ttlMs: TV_DETAIL_CACHE_MS,
});

/** Inflight dedupe — bulk schedule resolve must not stampede the same id. */
const tvDetailInflight = new Map<number, Promise<TmdbTvDetailPayload | null>>();

export async function fetchTmdbTvDetail(tmdbId: number): Promise<TmdbTvDetailPayload | null> {
  if (tvDetailCache.has(tmdbId)) return tvDetailCache.get(tmdbId) ?? null;
  const pending = tvDetailInflight.get(tmdbId);
  if (pending) return pending;

  const job = (async (): Promise<TmdbTvDetailPayload | null> => {
    try {
      const r = await fetch(tmdbUrl(`/tv/${tmdbId}`, { language: 'en-US' }), {
        headers: tmdbHeaders(),
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) {
        // Cache definitive misses only. Rate limits / 5xx must not poison airsToday for 30m.
        if (r.status === 404) tvDetailCache.set(tmdbId, null);
        return null;
      }
      const data = (await r.json()) as TmdbTvDetailPayload;
      tvDetailCache.set(tmdbId, data);
      return data;
    } catch {
      return null;
    } finally {
      tvDetailInflight.delete(tmdbId);
    }
  })();

  tvDetailInflight.set(tmdbId, job);
  return job;
}

export function formatAirDate(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** Compact YYYY-MM-DD for detail chrome. */
export function formatAirDateIso(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return m ? m[1] : iso.slice(0, 10);
}

export function startOfTodayUtc(): number {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

export function buildNextAirInfo(next: {
  air_date?: string;
  episode_number?: number;
  season_number?: number;
} | null | undefined): NextAirInfo | null {
  const airDate = next?.air_date || '';
  if (!airDate) return null;
  const seasonNumber = Number(next?.season_number) || 0;
  const episodeNumber = Number(next?.episode_number) || 0;
  const iso = formatAirDateIso(airDate);
  const label =
    episodeNumber <= 1
      ? `Season ${seasonNumber} · ${iso}`
      : `S${seasonNumber}E${episodeNumber} · ${iso}`;
  return { airDate, seasonNumber, episodeNumber, label };
}

export function withFriendlyNextAirLabel(info: NextAirInfo): NextAirInfo {
  return { ...info, label: buildNextAirLabelFriendly(info) };
}

export function buildNextAirLabelFriendly(info: NextAirInfo): string {
  const when = formatAirDate(info.airDate);
  return info.episodeNumber <= 1
    ? `Season ${info.seasonNumber} · ${when}`
    : `S${info.seasonNumber}E${info.episodeNumber} · ${when}`;
}

export function withFriendlyStreamingLabel(info: StreamingInfo): StreamingInfo {
  return { ...info, label: `Streaming · ${formatAirDate(info.releaseDate)}` };
}

export type TmdbReleaseGroup = {
  iso_3166_1?: string;
  release_dates?: Array<{ release_date?: string; type?: number }>;
};

/** TMDB type 4 = Digital. Prefer watch-region dates; never let another country override. */
export function pickDigitalRelease(groups: TmdbReleaseGroup[] | undefined): StreamingInfo | null {
  if (!groups?.length) return null;
  const region = (config.tmdb.watchRegion || 'US').toUpperCase();
  const digitalDates: Array<{ country: string; iso: string; t: number }> = [];
  for (const g of groups) {
    const country = String(g.iso_3166_1 || '').toUpperCase();
    for (const rd of g.release_dates || []) {
      if (Number(rd.type) !== 4) continue;
      const iso = formatAirDateIso(rd.release_date || '');
      const t = Date.parse(iso);
      if (!iso || !Number.isFinite(t)) continue;
      digitalDates.push({ country, iso, t });
    }
  }
  if (!digitalDates.length) return null;

  const today = startOfTodayUtc();
  const weekAgo = today - 7 * 24 * 60 * 60 * 1000;

  const inRegion = (countries: string[]) =>
    digitalDates.filter((d) => countries.includes(d.country));

  // Prefer the configured region, then US — never a random country's future date.
  let scoped = inRegion([region]);
  if (!scoped.length && region !== 'US') scoped = inRegion(['US']);
  if (!scoped.length) {
    // No regional digital date at all: only then consider global, and only upcoming.
    const upcoming = digitalDates.filter((d) => d.t >= today).sort((a, b) => a.t - b.t);
    const pick = upcoming[0];
    return pick ? { releaseDate: pick.iso, label: `Streaming · ${pick.iso}` } : null;
  }

  // Regional: show upcoming/today; otherwise a very recent past window; else hide (already out).
  const upcoming = scoped.filter((d) => d.t >= today).sort((a, b) => a.t - b.t);
  if (upcoming.length) {
    const pick = upcoming[0];
    return { releaseDate: pick.iso, label: `Streaming · ${pick.iso}` };
  }
  const recent = scoped.filter((d) => d.t >= weekAgo && d.t < today).sort((a, b) => b.t - a.t);
  if (recent.length) {
    const pick = recent[0];
    return { releaseDate: pick.iso, label: `Streaming · ${pick.iso}` };
  }
  return null;
}

export const COMING_SOON_DAYS = 180;

export type DatePrecision = 'day' | 'month' | 'year';

export type ScheduleInfo = {
  nextDate: string | null;
  kind: 'season' | 'episode' | 'streaming' | 'theatrical' | null;
  /** When TMDB only exposes a year (no month/day). */
  yearOnly?: number | null;
  precision?: DatePrecision;
};

/** Movie schedule resolution cache. */
export const MOVIE_SCHEDULE_CACHE_MS = 30 * 60 * 1000;
export const movieScheduleCache = new TtlLruCache<ScheduleInfo, number>({
  maxEntries: UP_NEXT_CACHE_MAX,
  ttlMs: MOVIE_SCHEDULE_CACHE_MS,
});
/** Parse TMDB/TVDB-ish date strings, including year-only (`2027`) and `YYYY-MM`. */
export function parseScheduleDate(raw: string | null | undefined): {
  iso: string;
  year: number;
  precision: DatePrecision;
} | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/^\d{4}$/.test(trimmed)) {
    const year = Number(trimmed);
    return { iso: `${year}-01-01`, year, precision: 'year' };
  }
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    const year = Number(trimmed.slice(0, 4));
    return { iso: `${trimmed}-01`, year, precision: 'month' };
  }
  // YYYY-00-00 / incomplete
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!month || month < 1 || month > 12) {
    return { iso: `${year}-01-01`, year, precision: 'year' };
  }
  if (!day || day < 1) {
    return { iso: `${year}-${String(month).padStart(2, '0')}-01`, year, precision: 'month' };
  }
  return {
    iso: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    year,
    precision: 'day',
  };
}

export function daysUntilIso(iso: string): number {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 0;
  return Math.ceil((t - startOfTodayUtc()) / (24 * 60 * 60 * 1000));
}

export function currentYear(): number {
  return new Date().getFullYear();
}

export function isComingSoonSchedule(
  schedule: ScheduleInfo,
  opts?: { forceQueue?: boolean; forceComingSoon?: boolean }
): boolean {
  if (opts?.forceQueue) return false;
  if (opts?.forceComingSoon) return true;
  // Year known, month not: future calendar years → Coming Soon.
  if (schedule.precision === 'year' && schedule.yearOnly != null) {
    return schedule.yearOnly > currentYear();
  }
  if (!schedule.nextDate) return false;
  if (schedule.precision === 'year') {
    const y = Number(schedule.nextDate.slice(0, 4));
    return Number.isFinite(y) && y > currentYear();
  }
  const days = daysUntilIso(schedule.nextDate);
  if (days < 1) return false;
  // Movies: stay in Coming Soon for the whole theatrical wait (not just ≤6 months).
  // After opening night, schedule clears and they move to Up Next until digital lands.
  if (schedule.kind === 'theatrical') return true;
  // TV / streaming: Coming Soon = 1 day … 6 months out.
  return days <= COMING_SOON_DAYS;
}

export async function regionHasFlatrate(type: 'movie' | 'tv', tmdbId: number): Promise<boolean> {
  try {
    const path = type === 'tv' ? `/tv/${tmdbId}/watch/providers` : `/movie/${tmdbId}/watch/providers`;
    const r = await fetch(tmdbUrl(path), {
      headers: tmdbHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return false;
    const data = (await r.json()) as {
      results?: Record<string, { flatrate?: unknown[] }>;
    };
    const region = (config.tmdb.watchRegion || 'US').toUpperCase();
    const block = data.results?.[region] || data.results?.US;
    return Boolean(block?.flatrate?.length);
  } catch {
    return false;
  }
}

export function pickRegionalDates(
  groups: TmdbReleaseGroup[] | undefined,
  types: number[]
): Array<{ iso: string; year: number; precision: DatePrecision; t: number }> {
  const region = (config.tmdb.watchRegion || 'US').toUpperCase();
  const out: Array<{ iso: string; year: number; precision: DatePrecision; t: number; country: string }> =
    [];
  for (const g of groups || []) {
    const country = String(g.iso_3166_1 || '').toUpperCase();
    for (const rd of g.release_dates || []) {
      if (!types.includes(Number(rd.type))) continue;
      const parsed = parseScheduleDate(rd.release_date || '');
      if (!parsed) continue;
      out.push({ ...parsed, t: Date.parse(parsed.iso), country });
    }
  }
  let scoped = out.filter((d) => d.country === region);
  if (!scoped.length && region !== 'US') scoped = out.filter((d) => d.country === 'US');
  if (!scoped.length) scoped = out;
  return scoped.map(({ iso, year, precision, t }) => ({ iso, year, precision, t }));
}

export async function resolveItemSchedule(item: { type: 'movie' | 'tv'; tmdbId?: number | null }): Promise<ScheduleInfo> {
  if (!item.tmdbId) return { nextDate: null, kind: null };
  if (item.type === 'tv') {
    return resolveTvSchedule(item.tmdbId);
  }
  return resolveMovieSchedule(item.tmdbId);
}

export async function resolveTvSchedule(tmdbId: number): Promise<ScheduleInfo> {
  try {
    const data = await fetchTmdbTvDetail(tmdbId);
    if (!data) return { nextDate: null, kind: null };

    const next = data.next_episode_to_air;
    if (next?.air_date) {
      const parsed = parseScheduleDate(next.air_date);
      if (parsed) {
        const kind = (Number(next.episode_number) || 0) <= 1 ? 'season' : 'episode';
        return {
          nextDate: parsed.iso,
          kind,
          precision: parsed.precision,
          yearOnly: parsed.precision === 'year' ? parsed.year : null,
        };
      }
    }

    // Upcoming season row with a date (or year-only) but no next_episode yet.
    const today = startOfTodayUtc();
    const seasonCandidates: Array<{
      parsed: NonNullable<ReturnType<typeof parseScheduleDate>>;
    }> = [];
    for (const s of data.seasons || []) {
      if ((s.season_number || 0) <= 0 || !s.air_date) continue;
      const parsed = parseScheduleDate(s.air_date);
      if (!parsed) continue;
      if (parsed.precision === 'year') {
        if (parsed.year >= currentYear()) seasonCandidates.push({ parsed });
      } else if (Date.parse(parsed.iso) >= today) {
        seasonCandidates.push({ parsed });
      }
    }
    seasonCandidates.sort((a, b) => Date.parse(a.parsed.iso) - Date.parse(b.parsed.iso));

    const upcoming = seasonCandidates[0];
    if (upcoming) {
      return {
        nextDate: upcoming.parsed.iso,
        kind: 'season',
        precision: upcoming.parsed.precision,
        yearOnly: upcoming.parsed.precision === 'year' ? upcoming.parsed.year : null,
      };
    }
    return { nextDate: null, kind: null };
  } catch {
    return { nextDate: null, kind: null };
  }
}

/**
 * Movies:
 * - Before theatrical → schedule off theatrical (Coming Soon until opening day)
 * - After theatrical, no digital yet → Up Next (null schedule)
 * - Digital date announced → schedule off digital (Coming Soon if within 6 months)
 */
export async function resolveMovieSchedule(tmdbId: number): Promise<ScheduleInfo> {
  const cached = movieScheduleCache.get(tmdbId);
  if (cached) return cached;

  let info: ScheduleInfo = { nextDate: null, kind: null };
  if (await regionHasFlatrate('movie', tmdbId)) {
    movieScheduleCache.set(tmdbId, info);
    return info;
  }

  try {
    const r = await fetch(
      tmdbUrl(`/movie/${tmdbId}`, { append_to_response: 'release_dates' }),
      { headers: tmdbHeaders() }
    );
    if (!r.ok) {
      movieScheduleCache.set(tmdbId, info);
      return info;
    }
    const data = (await r.json()) as {
      release_date?: string;
      release_dates?: { results?: TmdbReleaseGroup[] };
    };

    const digitalAll = pickRegionalDates(data.release_dates?.results, [4]);
    const today = startOfTodayUtc();
    const digitalFuture = digitalAll.filter((d) => d.t >= today).sort((a, b) => a.t - b.t);
    const digitalPast = digitalAll.filter((d) => d.t < today);

    if (digitalFuture.length) {
      const d = digitalFuture[0];
      info = {
        nextDate: d.iso,
        kind: 'streaming',
        precision: d.precision,
        yearOnly: d.precision === 'year' ? d.year : null,
      };
      movieScheduleCache.set(tmdbId, info);
      return info;
    }
    // Digital already happened → treat as available (Up Next), even without flatrate row yet.
    if (digitalPast.length) {
      movieScheduleCache.set(tmdbId, info);
      return info;
    }

    // No digital date published: use theatrical until it's out, then Up Next.
    const theatrical = pickRegionalDates(data.release_dates?.results, [2, 3]);
    if (!theatrical.length && data.release_date) {
      const parsed = parseScheduleDate(data.release_date);
      if (parsed) theatrical.push({ ...parsed, t: Date.parse(parsed.iso) });
    }

    const theatricalFuture = theatrical.filter((d) => {
      if (d.precision === 'year') return d.year > currentYear();
      return d.t >= today;
    }).sort((a, b) => a.t - b.t);

    if (theatricalFuture.length) {
      const d = theatricalFuture[0];
      info = {
        nextDate: d.iso,
        kind: 'theatrical',
        precision: d.precision,
        yearOnly: d.precision === 'year' ? d.year : null,
      };
      movieScheduleCache.set(tmdbId, info);
      return info;
    }

    // Theatrical already out, no digital date yet → Up Next automatically.
    movieScheduleCache.set(tmdbId, info);
    return info;
  } catch {
    movieScheduleCache.set(tmdbId, info);
    return info;
  }
}

export async function fetchTvNextAir(tmdbId: number): Promise<NextAirInfo | null> {
  if (nextAirCache.has(tmdbId)) return nextAirCache.get(tmdbId) ?? null;

  try {
    const data = await fetchTmdbTvDetail(tmdbId);
    if (!data) {
      nextAirCache.set(tmdbId, null);
      return null;
    }
    const info = buildNextAirInfo(data.next_episode_to_air);
    nextAirCache.set(tmdbId, info);
    return info;
  } catch {
    nextAirCache.set(tmdbId, null);
    return null;
  }
}

export async function fetchMovieStreaming(tmdbId: number): Promise<StreamingInfo | null> {
  if (streamingCache.has(tmdbId)) return streamingCache.get(tmdbId) ?? null;

  try {
    if (await regionHasFlatrate('movie', tmdbId)) {
      streamingCache.set(tmdbId, null);
      return null;
    }
    const r = await fetch(tmdbUrl(`/movie/${tmdbId}/release_dates`), {
      headers: tmdbHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      streamingCache.set(tmdbId, null);
      return null;
    }
    const data = (await r.json()) as { results?: TmdbReleaseGroup[] };
    const info = pickDigitalRelease(data.results);
    streamingCache.set(tmdbId, info);
    return info;
  } catch {
    streamingCache.set(tmdbId, null);
    return null;
  }
}

export function pickLogo(
  logos: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }> | undefined
): string | null {
  if (!logos?.length) return null;
  const ranked = [...logos].sort((a, b) => {
    const score = (l: { iso_639_1?: string | null; vote_average?: number }) => {
      let s = Number(l.vote_average || 0);
      if (l.iso_639_1 === 'en') s += 100;
      if (!l.iso_639_1) s += 40;
      return s;
    };
    return score(b) - score(a);
  });
  const path = ranked[0]?.file_path;
  return proxyMediaUrl(path ? `https://image.tmdb.org/t/p/w500${path}` : null);
}
export async function fetchTmdbNewEpisodeCandidate(
  tmdbId: number
): Promise<{ airDate: string; seasonNumber: number; episodeNumber: number; name?: string | null } | null> {
  try {
    const data = await fetchTmdbTvDetail(tmdbId);
    if (!data) return null;
    const next = data.next_episode_to_air;
    if (!next?.air_date) return null;
    const seasonNumber = Number(next.season_number) || 0;
    const episodeNumber = Number(next.episode_number) || 0;
    if (seasonNumber < 1 || episodeNumber < 1) return null;
    return {
      airDate: next.air_date,
      seasonNumber,
      episodeNumber,
      name: next.name || null,
    };
  } catch {
    return null;
  }
}
