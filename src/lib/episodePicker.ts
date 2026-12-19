import { useEffect, useRef, useState } from 'react';
import { api } from './api';

export type SeasonRow = {
  seasonNumber: number;
  name: string;
  episodeCount?: number;
  airDate?: string | null;
};

export type EpisodeRow = {
  episodeNumber: number;
  name: string;
  overview?: string;
  airDate?: string | null;
  id?: string;
  played?: boolean;
};

export function tmdbSeasonUrls(tmdbId: number) {
  return {
    seasons: `/api/ha/now-playing/meta/tv/${tmdbId}/seasons`,
    episodes: (season: number) =>
      `/api/ha/now-playing/meta/tv/${tmdbId}/seasons/${season}`,
  };
}

export function upNextSeasonUrls(itemId: string) {
  return {
    seasons: `/api/up-next/${encodeURIComponent(itemId)}/seasons`,
    episodes: (season: number) =>
      `/api/up-next/${encodeURIComponent(itemId)}/seasons/${season}`,
  };
}

export function jellyfinSeasonUrls(jellyfinId: string) {
  return {
    seasons: `/api/jellyfin/series/${encodeURIComponent(jellyfinId)}/seasons`,
    episodes: (season: number) =>
      `/api/jellyfin/series/${encodeURIComponent(jellyfinId)}/episodes?season=${season}`,
  };
}

/** Shared gen-counter fetch for season + episode lists. */
export function useSeasonEpisodeLists(opts: {
  enabled: boolean;
  seasonsUrl: string | null;
  episodesUrlFor: ((season: number) => string | null) | null;
  initialSeason?: number | null;
}) {
  const [seasons, setSeasons] = useState<SeasonRow[]>([]);
  const [seasonNumber, setSeasonNumber] = useState<number | null>(opts.initialSeason || null);
  const [episodes, setEpisodes] = useState<EpisodeRow[]>([]);
  const [loadingSeasons, setLoadingSeasons] = useState(false);
  const [loadingEps, setLoadingEps] = useState(false);
  const [error, setError] = useState('');
  const [useManualForm, setUseManualForm] = useState(false);
  const seasonGen = useRef(0);
  const epGen = useRef(0);

  useEffect(() => {
    if (!opts.enabled || !opts.seasonsUrl) {
      if (!opts.enabled) return;
      setSeasons([]);
      setUseManualForm(true);
      return;
    }
    const gen = ++seasonGen.current;
    setLoadingSeasons(true);
    setError('');
    void api<{ seasons: SeasonRow[] }>(opts.seasonsUrl)
      .then((data) => {
        if (gen !== seasonGen.current) return;
        const list = data.seasons || [];
        setSeasons(list);
        setUseManualForm(!list.length);
        setSeasonNumber((prev) => prev || list[0]?.seasonNumber || null);
      })
      .catch((err) => {
        if (gen !== seasonGen.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setUseManualForm(true);
      })
      .finally(() => {
        if (gen === seasonGen.current) setLoadingSeasons(false);
      });
  }, [opts.enabled, opts.seasonsUrl]);

  useEffect(() => {
    const url =
      seasonNumber && opts.episodesUrlFor ? opts.episodesUrlFor(seasonNumber) : null;
    if (!opts.enabled || !seasonNumber || useManualForm || !url) {
      setEpisodes([]);
      return;
    }
    const gen = ++epGen.current;
    setLoadingEps(true);
    setError('');
    void api<{ episodes: EpisodeRow[] }>(url)
      .then((data) => {
        if (gen !== epGen.current) return;
        setEpisodes(data.episodes || []);
      })
      .catch((err) => {
        if (gen !== epGen.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setEpisodes([]);
        setUseManualForm(true);
      })
      .finally(() => {
        if (gen === epGen.current) setLoadingEps(false);
      });
  }, [opts.enabled, opts.seasonsUrl, seasonNumber, useManualForm]);

  return {
    seasons,
    seasonNumber,
    setSeasonNumber,
    episodes,
    loadingSeasons,
    loadingEps,
    loading: loadingSeasons || loadingEps,
    error,
    setError,
    useManualForm,
    setUseManualForm,
  };
}

export function parseManualSeasonEpisode(
  seasonRaw: string,
  episodeRaw: string
): { seasonNumber: number; episodeNumber: number } | null {
  const s = Number(seasonRaw);
  const e = Number(episodeRaw);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 1 || e < 1) return null;
  return { seasonNumber: s, episodeNumber: e };
}
