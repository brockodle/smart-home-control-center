import { config } from '../config.js';
import { upstreamJson } from './http.js';
import type { JellyfinFocusHint } from './upNextFocus.js';
import { formatEpisodeLabel } from './upNextFocus.js';

export function jellyfinConfigured(): boolean {
  return Boolean(config.jellyfin.apiKey && config.jellyfin.userId);
}

/** Jellyfin 10.11+ / 12.x rejected legacy X-Emby-Token; use MediaBrowser Authorization. */
export function jellyfinHeaders(): Record<string, string> {
  const token = config.jellyfin.apiKey;
  return {
    Authorization: `MediaBrowser Client="TouchscreenHome", Device="Hub", DeviceId="touchscreen-home", Version="1.0.0", Token="${token}"`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

type JellyfinItem = {
  Id: string;
  Name?: string;
  Type?: string;
  Overview?: string;
  SeriesId?: string;
  SeriesName?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  UserData?: {
    Played?: boolean;
    PlaybackPositionTicks?: number;
    PlayedPercentage?: number;
  };
  ProviderIds?: Record<string, string>;
};

export type JellyfinLibraryMatch = {
  jellyfinId: string;
  name: string | null;
  type: string;
  providerIds: Record<string, string>;
};

/** Read common Jellyfin/Emby provider id key variants. */
export function readProviderId(
  providerIds: Record<string, string> | undefined,
  family: 'tmdb' | 'tvdb'
): string | null {
  if (!providerIds) return null;
  const keys =
    family === 'tmdb'
      ? ['Tmdb', 'tmdb', 'TMDB', 'TmdbId', 'MovieDb']
      : ['Tvdb', 'tvdb', 'TVDB', 'TvdbId', 'TheTVDB'];
  for (const key of keys) {
    const raw = providerIds[key];
    if (raw != null && String(raw).trim() !== '') return String(raw).trim();
  }
  return null;
}

/** Strict match: never accept an item whose provider IDs don't equal the requested ids. */
export function itemMatchesProviders(
  item: { Name?: string; ProviderIds?: Record<string, string> },
  input: { tmdbId?: string | null; tvdbId?: string | null; title?: string | null }
): boolean {
  const tmdbWanted = input.tmdbId ? String(input.tmdbId).trim() : '';
  const tvdbWanted = input.tvdbId ? String(input.tvdbId).trim() : '';
  const tmdbGot = readProviderId(item.ProviderIds, 'tmdb');
  const tvdbGot = readProviderId(item.ProviderIds, 'tvdb');

  if (tmdbWanted && tmdbGot && tmdbGot === tmdbWanted) return true;
  if (tvdbWanted && tvdbGot && tvdbGot === tvdbWanted) return true;

  // No provider id on either side → never fuzzy-match by title alone for focus.
  return false;
}

function toMatch(item: JellyfinItem, fallbackType: string): JellyfinLibraryMatch {
  return {
    jellyfinId: item.Id,
    name: item.Name || null,
    type: item.Type || fallbackType,
    providerIds: item.ProviderIds || {},
  };
}

function pickVerified(
  items: JellyfinItem[],
  input: { tmdbId?: string | null; tvdbId?: string | null },
  includeTypes: string
): JellyfinLibraryMatch | null {
  for (const item of items) {
    if (itemMatchesProviders(item, input)) return toMatch(item, includeTypes);
  }
  return null;
}

async function queryItems(params: Record<string, string>): Promise<JellyfinItem[]> {
  if (!jellyfinConfigured()) return [];
  const u = new URL(
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items`
  );
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const r = await upstreamJson(u.toString(), { headers: jellyfinHeaders() });
  if (!r.ok) return [];
  return Array.isArray((r.data as { Items?: JellyfinItem[] })?.Items)
    ? (r.data as { Items: JellyfinItem[] }).Items
    : [];
}

export async function lookupJellyfinByProviders(input: {
  type: 'movie' | 'tv';
  tmdbId?: number | null;
  tvdbId?: number | null;
  title?: string | null;
}): Promise<JellyfinLibraryMatch | null> {
  if (!jellyfinConfigured()) return null;
  const tmdbId = input.tmdbId != null && Number.isFinite(Number(input.tmdbId))
    ? String(input.tmdbId)
    : '';
  const tvdbId = input.tvdbId != null && Number.isFinite(Number(input.tvdbId))
    ? String(input.tvdbId)
    : '';
  if (!tmdbId && !tvdbId) return null;

  const includeTypes = input.type === 'tv' ? 'Series' : 'Movie';
  const providerKeys: string[] = [];
  if (tmdbId) providerKeys.push(`Tmdb.${tmdbId}`, `Tmdb|${tmdbId}`);
  if (tvdbId) providerKeys.push(`Tvdb.${tvdbId}`, `Tvdb|${tvdbId}`);

  const verifyInput = { tmdbId, tvdbId };

  // 1) Provider-id queries — verify every hit before accepting (Jellyfin sometimes
  // ignores AnyProviderIdEquals and returns unrelated library items).
  for (const key of providerKeys) {
    const items = await queryItems({
      Recursive: 'true',
      IncludeItemTypes: includeTypes,
      AnyProviderIdEquals: key,
      Limit: '25',
      Fields: 'ProviderIds,UserData',
    });
    const match = pickVerified(items, verifyInput, includeTypes);
    if (match) return match;
  }

  // 2) Title search fallback, still requiring exact provider id match.
  const title = (input.title || '').trim();
  if (title) {
    const items = await queryItems({
      Recursive: 'true',
      IncludeItemTypes: includeTypes,
      SearchTerm: title,
      Limit: '25',
      Fields: 'ProviderIds,UserData',
    });
    const match = pickVerified(items, verifyInput, includeTypes);
    if (match) return match;
  }

  return null;
}

export async function fetchNextUpForSeries(seriesId: string): Promise<JellyfinItem | null> {
  if (!jellyfinConfigured() || !seriesId) return null;
  const url =
    `${config.jellyfin.url}/Shows/NextUp` +
    `?UserId=${encodeURIComponent(config.jellyfin.userId)}` +
    `&SeriesId=${encodeURIComponent(seriesId)}&Limit=5&Fields=UserData`;
  const r = await upstreamJson(url, { headers: jellyfinHeaders() });
  if (!r.ok) return null;
  const items = Array.isArray((r.data as { Items?: JellyfinItem[] })?.Items)
    ? (r.data as { Items: JellyfinItem[] }).Items
    : [];
  // Some Jellyfin builds ignore SeriesId — only accept episodes for this series.
  const match = items.find((ep) => !ep.SeriesId || ep.SeriesId === seriesId);
  return match || null;
}

export async function fetchItem(itemId: string): Promise<JellyfinItem | null> {
  if (!jellyfinConfigured() || !itemId) return null;
  const url =
    `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items/${encodeURIComponent(itemId)}` +
    `?Fields=UserData`;
  const r = await upstreamJson(url, { headers: jellyfinHeaders() });
  if (!r.ok || !r.data || typeof r.data !== 'object') return null;
  return r.data as JellyfinItem;
}

export async function findSeriesEpisode(
  seriesId: string,
  seasonNumber: number,
  episodeNumber: number
): Promise<JellyfinItem | null> {
  if (!jellyfinConfigured() || !seriesId) return null;
  const url =
    `${config.jellyfin.url}/Shows/${encodeURIComponent(seriesId)}/Episodes` +
    `?UserId=${encodeURIComponent(config.jellyfin.userId)}` +
    `&Season=${encodeURIComponent(String(seasonNumber))}` +
    `&Fields=UserData&Limit=200`;
  const r = await upstreamJson(url, { headers: jellyfinHeaders() });
  if (!r.ok) return null;
  const items = Array.isArray((r.data as { Items?: JellyfinItem[] })?.Items)
    ? (r.data as { Items: JellyfinItem[] }).Items
    : [];
  return (
    items.find(
      (ep) =>
        (!ep.SeriesId || ep.SeriesId === seriesId) &&
        Number(ep.ParentIndexNumber) === seasonNumber &&
        Number(ep.IndexNumber) === episodeNumber
    ) || null
  );
}

export async function fetchSeriesSeasons(seriesId: string): Promise<
  Array<{ id: string; name: string; seasonNumber: number; episodeCount?: number }>
> {
  if (!jellyfinConfigured() || !seriesId) return [];
  const url =
    `${config.jellyfin.url}/Shows/${encodeURIComponent(seriesId)}/Seasons` +
    `?UserId=${encodeURIComponent(config.jellyfin.userId)}&Fields=BasicSyncInfo`;
  const r = await upstreamJson(url, { headers: jellyfinHeaders() });
  if (!r.ok) return [];
  const items = Array.isArray((r.data as { Items?: JellyfinItem[] })?.Items)
    ? (r.data as { Items: JellyfinItem[] }).Items
    : [];
  return items
    .map((s) => ({
      id: s.Id,
      name: s.Name || `Season ${s.IndexNumber || 0}`,
      seasonNumber: Number(s.IndexNumber) || 0,
    }))
    .filter((s) => s.seasonNumber > 0)
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export async function fetchSeriesEpisodes(
  seriesId: string,
  seasonNumber: number
): Promise<
  Array<{
    id: string;
    name: string;
    seasonNumber: number;
    episodeNumber: number;
    overview?: string;
    played?: boolean;
  }>
> {
  if (!jellyfinConfigured() || !seriesId) return [];
  const url =
    `${config.jellyfin.url}/Shows/${encodeURIComponent(seriesId)}/Episodes` +
    `?UserId=${encodeURIComponent(config.jellyfin.userId)}` +
    `&Season=${encodeURIComponent(String(seasonNumber))}` +
    `&Fields=Overview,UserData&Limit=200`;
  const r = await upstreamJson(url, { headers: jellyfinHeaders() });
  if (!r.ok) return [];
  const items = Array.isArray((r.data as { Items?: JellyfinItem[] })?.Items)
    ? (r.data as { Items: JellyfinItem[] }).Items
    : [];
  return items
    .filter((ep) => !ep.SeriesId || ep.SeriesId === seriesId)
    .map((ep) => ({
      id: ep.Id,
      name: ep.Name || `Episode ${ep.IndexNumber || 0}`,
      seasonNumber: Number(ep.ParentIndexNumber) || seasonNumber,
      episodeNumber: Number(ep.IndexNumber) || 0,
      overview: (ep.Overview || '').trim() || undefined,
      played: Boolean(ep.UserData?.Played),
    }))
    .filter((ep) => ep.episodeNumber > 0)
    .sort((a, b) => a.episodeNumber - b.episodeNumber);
}

const INCOMPLETE_MOVIE_MAX_PERCENT = 95;

export async function jellyfinFocusForLibraryItem(input: {
  type: 'movie' | 'tv';
  libraryId: string;
}): Promise<JellyfinFocusHint | null> {
  if (input.type === 'tv') {
    const next = await fetchNextUpForSeries(input.libraryId);
    if (!next?.Id) return null;
    if (next.SeriesId && next.SeriesId !== input.libraryId) return null;
    const seasonNumber = Number(next.ParentIndexNumber) || 0;
    const episodeNumber = Number(next.IndexNumber) || 0;
    return {
      kind: 'episode',
      jellyfinId: next.Id,
      label: formatEpisodeLabel(seasonNumber, episodeNumber, next.Name),
      seasonNumber: seasonNumber || undefined,
      episodeNumber: episodeNumber || undefined,
    };
  }

  const item = await fetchItem(input.libraryId);
  if (!item?.Id) return null;
  const percent = Number(item.UserData?.PlayedPercentage);
  const position = Number(item.UserData?.PlaybackPositionTicks) || 0;
  const played = Boolean(item.UserData?.Played);
  const incomplete =
    !played &&
    (position > 0 || (Number.isFinite(percent) && percent > 0 && percent < INCOMPLETE_MOVIE_MAX_PERCENT));
  if (!incomplete) return null;
  return {
    kind: 'movie',
    jellyfinId: item.Id,
    label: item.Name ? `Continue · ${item.Name}` : 'Continue watching',
    progressPercent: Number.isFinite(percent) ? Math.round(percent) : undefined,
  };
}

/** If focus has S/E but no jellyfin episode id, try to resolve it from the series. */
export async function attachJellyfinEpisodeId(
  seriesId: string | null | undefined,
  focus: { seasonNumber?: number; episodeNumber?: number; jellyfinId?: string } | null
): Promise<string | undefined> {
  if (!focus || focus.jellyfinId) return focus?.jellyfinId;
  if (!seriesId || !focus.seasonNumber || !focus.episodeNumber) return undefined;
  const ep = await findSeriesEpisode(seriesId, focus.seasonNumber, focus.episodeNumber);
  return ep?.Id;
}
