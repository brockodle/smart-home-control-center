import { config } from '../config.js';
import { proxyMediaUrl } from './mediaUrl.js';

export function tmdbHeaders(): HeadersInit {
  if (config.tmdb.accessToken) {
    return {
      Authorization: `Bearer ${config.tmdb.accessToken}`,
      Accept: 'application/json',
    };
  }
  return { Accept: 'application/json' };
}

export function tmdbUrl(path: string, params: Record<string, string> = {}) {
  const u = new URL(`https://api.themoviedb.org/3${path}`);
  if (!config.tmdb.accessToken && config.tmdb.apiKey) {
    u.searchParams.set('api_key', config.tmdb.apiKey);
  }
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

export function tmdbImg(path: string | null | undefined, size: string): string | null {
  return proxyMediaUrl(path ? `https://image.tmdb.org/t/p/${size}${path}` : null);
}

export type TmdbSeasonDto = {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  airDate: string | null;
};

export type TmdbEpisodeDto = {
  episodeNumber: number;
  name: string;
  overview: string;
  airDate: string | null;
};

export function mapTmdbSeasons(
  seasons:
    | Array<{
        season_number?: number;
        name?: string;
        episode_count?: number;
        air_date?: string | null;
      }>
    | undefined
): TmdbSeasonDto[] {
  return (seasons || [])
    .filter((s) => (s.season_number || 0) > 0)
    .map((s) => ({
      seasonNumber: Number(s.season_number) || 0,
      name: s.name || `Season ${s.season_number}`,
      episodeCount: Number(s.episode_count) || 0,
      airDate: s.air_date || null,
    }))
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
}

export function mapTmdbEpisodes(
  episodes:
    | Array<{
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
      }>
    | undefined
): TmdbEpisodeDto[] {
  return (episodes || [])
    .map((ep) => ({
      episodeNumber: Number(ep.episode_number) || 0,
      name: ep.name || `Episode ${ep.episode_number}`,
      overview: (ep.overview || '').trim(),
      airDate: ep.air_date || null,
    }))
    .filter((ep) => ep.episodeNumber > 0)
    .sort((a, b) => a.episodeNumber - b.episodeNumber);
}

export function tmdbConfigured(): boolean {
  return Boolean(config.tmdb.apiKey || config.tmdb.accessToken);
}
