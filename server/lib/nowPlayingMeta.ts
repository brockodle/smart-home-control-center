import { config } from '../config.js';
import { decodeMediaText } from './decodeMediaText.js';
import { proxyMediaUrl } from './mediaUrl.js';
import { tmdbHeaders, tmdbImg, tmdbUrl } from './tmdbClient.js';
import { getTvdbToken } from './tvdbAuth.js';
import {
  castCorrectionKey,
  correctionStatus,
  getDismissedIds,
  getOverride,
  setEpisodeOverride,
} from './nowPlayingCorrections.js';
import {
  audiobookBookFingerprint,
  audiobookOverrideMatchesFingerprint,
} from './audiobookIdentity.js';
import { looksLikeBluetoothAudiobookCast } from './audiobookCastHeuristics.js';
import {
  detectNativeEpisodeChange,
  nativeContentFingerprint,
} from './nativeEpisodePin.js';
import { noteNativeAppPresence } from './nativeAppPresence.js';
import {
  getAudnexusBook,
  parseAudibleAsin,
  type AudnexusBookDto,
} from './audnexusClient.js';
import {
  loadAudibleLibraryBooks,
  matchAudibleLibraryBook,
  matchAudibleLibraryBookWithChapters,
  searchAudibleLibraryBooks,
} from './audibleLibraryMatch.js';
import {
  buildAudiobookSearchQuery,
  getOpenLibraryWork,
  isAudiobookApp,
  parseAudiobookChapter,
  audiobookChapterLabel,
  searchOpenLibraryBooks,
  type OpenLibraryBookDto,
} from './openLibraryClient.js';
import {
  absItemCoverApiPath,
  findAbsItemByAsin,
  findAbsShelfForSearchPick,
  getAbsLibraryItem,
  itemAuthor,
  itemDescription,
  itemTitle,
  matchAbsLibraryItem,
  matchAbsLibraryItemWithChapters,
  searchAbsLibrary,
} from './audiobookshelfClient.js';
import { isPlaceholderCastTitle } from './jellyfinHaEnrichment.js';
import {
  getYoutubeVideo,
  isYoutubeApp,
  parseYoutubeVideoId,
  searchYoutubeVideos,
  youtubeHqThumbUrl,
  type YoutubeVideoDto,
} from './youtubeClient.js';
import {
  getMusicBrainzReleaseGroup,
  isMusicCast,
  matchMusicBrainzReleaseGroup,
  searchMusicBrainzReleaseGroups,
  type MusicBrainzReleaseGroupDto,
} from './musicBrainzClient.js';
import { TtlLruCache } from './ttlLruCache.js';
import type { NowPlayingMeta, NowPlayingMetaQuery } from './nowPlayingMetaTypes.js';
import {
  chapterOpts,
  enrichAudiobookCoverArt,
  metaFromAbsLibraryItem,
  metaFromAudnexusBook,
  metaFromMusicRelease,
  metaFromOpenLibraryBook,
  metaFromYoutubeOverride,
  metaFromYoutubeVideo,
  withAudiobookChapter,
} from './nowPlayingMetaProviders.js';

export type { NowPlayingMeta, NowPlayingMetaQuery } from './nowPlayingMetaTypes.js';

type TmdbSearchHit = {
  id: number;
  media_type?: string;
  name?: string;
  title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  first_air_date?: string;
  release_date?: string;
  vote_average?: number;
  popularity?: number;
  genre_ids?: number[];
};

const CACHE_MS = 30 * 60 * 1000;
const META_CACHE_MAX = 200;
const metaCache = new TtlLruCache<NowPlayingMeta>({ maxEntries: META_CACHE_MAX, ttlMs: CACHE_MS });
/** Minimum title similarity (0–100) to accept a TMDB hit (music / silent casts). */
const MIN_TITLE_SIM = 90;
/**
 * Known streaming apps (Max / Netflix / etc.): accept show + episode probes at ≥80
 * so episode-only titles still resolve instead of empty NP art.
 */
export const VIDEO_MIN_TITLE_SIM = 80;
/** Inclusive band used when ranking multiple acceptable hits. */
const MAX_TITLE_SIM = 100;

/** Bump when ranking changes so stale wrong matches are not reused. */
const CACHE_VER = 'v23';

const WIKIDATA_UA =
  'TouchscreenHome/1.0 (homelab; now-playing episode enrichment)';

type EpisodeTitleMatch = {
  tmdbShowId: number;
  seasonNumber: number;
  episodeNumber: number;
  episodeName: string;
  similarity: number;
  seriesName?: string | null;
};

type WikidataSearchHit = {
  id: string;
  label: string;
  description: string;
  similarity: number;
};

const EPISODE_TITLE_CACHE_MS = 60 * 60 * 1000;
const episodeTitleCache = new TtlLruCache<EpisodeTitleMatch | null>({
  maxEntries: META_CACHE_MAX,
  ttlMs: EPISODE_TITLE_CACHE_MS,
});

export function invalidateNowPlayingMetaCache() {
  metaCache.clear();
  episodeTitleCache.clear();
  inShowEpisodeCache.clear();
  logoCache.clear();
  catalogShowCache.clear();
}

function pickLogoUrl(
  logos: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }> | undefined
): string | null {
  if (!logos?.length) return null;
  const ranked = [...logos].sort((a, b) => {
    const score = (l: { file_path?: string; iso_639_1?: string | null; vote_average?: number }) => {
      let s = Number(l.vote_average || 0);
      if (l.iso_639_1 === 'en') s += 100;
      if (!l.iso_639_1) s += 40;
      // Prefer crisp SVG wordmarks when available
      if (l.file_path?.endsWith('.svg')) s += 25;
      return s;
    };
    return score(b) - score(a);
  });
  const path = ranked[0]?.file_path;
  if (!path) return null;
  const size = path.endsWith('.svg') ? 'original' : 'w500';
  return tmdbImg(path, size);
}

export function parseSeasonEpisode(text: string): { season: number; episode: number } | null {
  const s = text.trim();
  if (!s) return null;
  const patterns = [
    /\bS(\d{1,2})\s*E(\d{1,3})\b/i,
    /\b(\d{1,2})x(\d{1,3})\b/i,
    /\bSeason\s+(\d{1,2})\s*[,:]?\s*Episode\s+(\d{1,3})\b/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const season = Number(m[1]);
    const episode = Number(m[2]);
    if (season > 0 && episode > 0) return { season, episode };
  }
  return null;
}

function cleanSearchTitle(raw: string): string {
  return raw
    .replace(/\bS\d{1,2}\s*E(\d{1,3})\b/gi, ' ')
    .replace(/\b\d{1,2}x\d{1,3}\b/gi, ' ')
    .replace(/\bSeason\s+\d{1,2}\b/gi, ' ')
    .replace(/\bEpisode\s+\d{1,3}\b/gi, ' ')
    .replace(/\s+[-–—]\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitle(raw: string): string {
  return decodeMediaText(raw)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Streaming apps play both movies and TV — never infer type from app alone. */

/**
 * Strong type signals from cast metadata only.
 * Ambiguous (`video` / empty) must stay `unknown` so movies are not forced into TV.
 */
export function mediaTypeHint(
  contentType?: string | null,
  seriesTitle?: string | null,
  _appName?: string | null,
  season?: number | null,
  episode?: number | null
): 'tv' | 'movie' | 'unknown' {
  if (seriesTitle) return 'tv';
  if (season || episode) return 'tv';
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('tv') || ct.includes('episode') || ct.includes('show')) return 'tv';
  if (ct === 'movie' || ct.includes('movie') || ct === 'film') return 'movie';
  return 'unknown';
}

/** Podcast apps / content types (no dedicated NP catalog — search stays narrow). */
export function isPodcastApp(
  appName?: string | null,
  contentType?: string | null
): boolean {
  const blob = `${appName || ''} ${contentType || ''}`.toLowerCase();
  if (!blob.trim()) return false;
  if (blob.includes('podcast')) return true;
  if (blob.includes('pocketcasts') || blob.includes('pocket_casts')) return true;
  if (blob.includes('podcastaddict') || blob.includes('podcast_addict')) return true;
  if (blob.includes('overcast')) return true;
  return false;
}

export type NowPlayingSearchScope =
  | 'all'
  | 'video'
  | 'youtube'
  | 'audiobook'
  | 'music'
  | 'podcast';

/**
 * Restrict Correct search providers from the playing app.
 * Native streaming apps with no cast detail → TV/movie only (not YouTube/books).
 */
export function searchScopeForApp(
  appName?: string | null,
  contentType?: string | null,
  mediaContentId?: string | null,
  signals?: {
    title?: string | null;
    artist?: string | null;
    album?: string | null;
    durationSec?: number | null;
    deviceName?: string | null;
  }
): NowPlayingSearchScope {
  if (isYoutubeApp(appName, contentType) || parseYoutubeVideoId(mediaContentId)) {
    return 'youtube';
  }
  if (
    isAudiobookApp(appName, contentType, {
      mediaContentId,
      title: signals?.title,
      artist: signals?.artist,
      album: signals?.album,
      durationSec: signals?.durationSec,
      deviceName: signals?.deviceName,
    })
  ) {
    return 'audiobook';
  }
  if (isPodcastApp(appName, contentType)) return 'podcast';
  if (
    isMusicCast({
      appName,
      contentType,
      mediaContentId,
    })
  ) {
    return 'music';
  }
  if ((appName || '').trim()) return 'video';
  return 'all';
}

function hitLabel(hit: TmdbSearchHit): string {
  return (hit.name || hit.title || '').trim();
}

/**
 * Title-only similarity 0–100.
 * Exact normalized titles → 100. Uses token F1 so missing/extra words
 * (e.g. dropping "Avatar" or adding "Aang") stay below the 90% band.
 * Phrase / multi-token containment (e.g. episode "Mountain of Madness" inside
 * cast "Mountain of Madness Part 2") lands in the 80–89 video accept band.
 */
export function titleSimilarity(query: string, candidate: string): number {
  const q = normalizeTitle(query);
  const c = normalizeTitle(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;

  const qTokens = q.split(' ').filter(Boolean);
  const cTokens = c.split(' ').filter(Boolean);
  if (!qTokens.length || !cTokens.length) return 0;

  const qSet = new Set(qTokens);
  const cSet = new Set(cTokens);
  let overlap = 0;
  for (const t of qSet) {
    if (cSet.has(t)) overlap += 1;
  }
  if (overlap === 0) return 0;

  const recall = overlap / qSet.size;
  const precision = overlap / cSet.size;
  const f1 = (2 * recall * precision) / (recall + precision);
  let score = Math.round(f1 * 100);

  // Full phrase / multi-token containment — cap at 89 so only the video (≥80)
  // accept band picks these up; silent music / default still requires ≥90 F1.
  if (q.includes(c) || c.includes(q)) {
    const shorter = q.length <= c.length ? q : c;
    const longer = q.length <= c.length ? c : q;
    const contained = Math.min(
      89,
      Math.round(85 + 15 * (shorter.length / Math.max(1, longer.length)))
    );
    score = Math.max(score, contained);
  } else {
    const [smaller, larger] =
      qSet.size <= cSet.size ? [qSet, cSet] : [cSet, qSet];
    if (smaller.size >= 2) {
      let all = true;
      for (const t of smaller) {
        if (!larger.has(t)) {
          all = false;
          break;
        }
      }
      if (all) {
        const contained = Math.min(
          89,
          Math.round(80 + 15 * (smaller.size / larger.size))
        );
        score = Math.max(score, contained);
      }
    }
  }

  return Math.max(0, Math.min(100, score));
}

/**
 * Rank hits for selection. Title similarity dominates; optional type preference
 * and popularity only break ties inside the accept band.
 */
export function scoreTmdbHit(
  query: string,
  hit: TmdbSearchHit,
  opts: { prefer?: 'tv' | 'movie' | null; wantTv?: boolean; minSim?: number }
): number {
  if (hit.media_type !== 'tv' && hit.media_type !== 'movie') return -Infinity;
  const minSim = opts.minSim ?? MIN_TITLE_SIM;
  const sim = titleSimilarity(query, hitLabel(hit));
  if (sim < minSim) return -Infinity;

  // Keep similarity as the primary key, then small tie-breakers.
  let score = sim * 100;
  const prefer =
    opts.prefer !== undefined
      ? opts.prefer
      : opts.wantTv === true
        ? 'tv'
        : opts.wantTv === false
          ? 'movie'
          : null;
  if (prefer === 'tv') {
    if (hit.media_type === 'tv') score += 30;
    else score -= 40;
  } else if (prefer === 'movie') {
    if (hit.media_type === 'movie') score += 30;
    else score -= 40;
  }
  score += Math.min(15, Math.log10((hit.popularity || 1) + 1) * 5);
  return score;
}

/** Accept anything in the title-similarity band (default 90–100%). */
export function isConfidentTmdbMatch(
  query: string,
  hit: TmdbSearchHit,
  minSim = MIN_TITLE_SIM
): boolean {
  const sim = titleSimilarity(query, hitLabel(hit));
  return sim >= minSim && sim <= MAX_TITLE_SIM;
}

/**
 * Among hits in the accept band, pick the best (type + popularity ties).
 */
function pickBestHit(
  query: string,
  results: TmdbSearchHit[],
  prefer: 'tv' | 'movie' | null,
  minSim = MIN_TITLE_SIM
): { hit: TmdbSearchHit; score: number; similarity: number } | null {
  const band = results
    .map((hit) => ({
      hit,
      similarity: titleSimilarity(query, hitLabel(hit)),
      score: scoreTmdbHit(query, hit, { prefer, minSim }),
    }))
    .filter(
      (x) =>
        x.similarity >= minSim &&
        x.similarity <= MAX_TITLE_SIM &&
        Number.isFinite(x.score)
    )
    .sort((a, b) => b.score - a.score || b.similarity - a.similarity);

  const best = band[0];
  if (!best) return null;
  return { hit: best.hit, score: best.score, similarity: best.similarity };
}

async function searchTmdb(path: string, query: string): Promise<TmdbSearchHit[]> {
  const res = await fetch(
    tmdbUrl(path, { query, include_adult: 'false', language: 'en-US' }),
    { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: TmdbSearchHit[] };
  return data.results || [];
}

/** Parse Wikidata episode descriptions like "episode of Rick and Morty (S2 E2)". */
export function parseWikidataEpisodeDescription(
  description: string
): { seriesHint: string; season: number; episode: number } | null {
  const m = description.match(
    /\bepisode of\s+(.+?)\s*\(\s*S\s*(\d{1,2})\s*E\s*(\d{1,3})\s*\)/i
  );
  if (!m) return null;
  const seriesHint = m[1].trim();
  const season = Number(m[2]);
  const episode = Number(m[3]);
  if (!seriesHint || !(season > 0) || !(episode > 0)) return null;
  return { seriesHint, season, episode };
}

async function searchWikidataEpisodeCandidates(
  query: string,
  minSim = MIN_TITLE_SIM
): Promise<WikidataSearchHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  try {
    const res = await fetch(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(q)}&language=en&uselang=en&type=item&limit=8&format=json`,
      {
        headers: { Accept: 'application/json', 'User-Agent': WIKIDATA_UA },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      search?: Array<{ id?: string; label?: string; description?: string }>;
    };
    return (data.search || [])
      .map((hit) => {
        const label = (hit.label || '').trim();
        const description = (hit.description || '').trim();
        const id = (hit.id || '').trim();
        if (!id || !label) return null;
        if (!/\bepisode\b/i.test(description)) return null;
        const similarity = titleSimilarity(q, label);
        if (similarity < minSim || similarity > MAX_TITLE_SIM) return null;
        return { id, label, description, similarity };
      })
      .filter((x): x is WikidataSearchHit => Boolean(x))
      .sort((a, b) => b.similarity - a.similarity);
  } catch {
    return [];
  }
}

async function wikidataImdbId(qid: string): Promise<string | null> {
  try {
    const res = await fetch(`https://www.wikidata.org/wiki/Special:EntityData/${qid}.json`, {
      headers: { Accept: 'application/json', 'User-Agent': WIKIDATA_UA },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      entities?: Record<
        string,
        {
          claims?: Record<
            string,
            Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>
          >;
        }
      >;
    };
    const ent = data.entities?.[qid] || Object.values(data.entities || {})[0];
    const claims = ent?.claims?.P345 || [];
    for (const c of claims) {
      const v = c.mainsnak?.datavalue?.value;
      if (typeof v === 'string' && /^tt\d+$/i.test(v)) return v;
    }
    return null;
  } catch {
    return null;
  }
}

async function tmdbEpisodeFromImdb(imdbId: string): Promise<{
  showId: number;
  seasonNumber: number;
  episodeNumber: number;
  name: string;
} | null> {
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) return null;
  try {
    const res = await fetch(
      tmdbUrl(`/find/${imdbId}`, { external_source: 'imdb_id', language: 'en-US' }),
      { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tv_episode_results?: Array<{
        name?: string;
        show_id?: number;
        season_number?: number;
        episode_number?: number;
      }>;
    };
    const ep = data.tv_episode_results?.[0];
    const showId = ep?.show_id;
    const seasonNumber = ep?.season_number;
    const episodeNumber = ep?.episode_number;
    if (!showId || !(seasonNumber && seasonNumber > 0) || !(episodeNumber && episodeNumber > 0)) {
      return null;
    }
    return {
      showId,
      seasonNumber,
      episodeNumber,
      name: (ep?.name || '').trim(),
    };
  } catch {
    return null;
  }
}

const inShowEpisodeCache = new TtlLruCache<EpisodeTitleMatch | null>({
  maxEntries: META_CACHE_MAX,
  ttlMs: EPISODE_TITLE_CACHE_MS,
});

/**
 * When the show is already known, scan TMDB season episode names for a title hit
 * in the accept band. Used for show-only overrides / series matches that still
 * need S/E from the cast title.
 */
export async function findEpisodeInShowByTitle(
  tmdbShowId: number,
  episodeTitle: string,
  opts?: { minSim?: number; recentSeasons?: number }
): Promise<EpisodeTitleMatch | null> {
  const minSim = opts?.minSim ?? MIN_TITLE_SIM;
  const recentSeasons =
    typeof opts?.recentSeasons === 'number' && opts.recentSeasons > 0
      ? Math.floor(opts.recentSeasons)
      : null;
  const q = cleanSearchTitle(episodeTitle) || episodeTitle.trim();
  if (!(tmdbShowId > 0) || q.length < 2) return null;
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) return null;

  const cacheKey = `${tmdbShowId}|${q.toLowerCase()}|${minSim}|r${recentSeasons || 'all'}`;
  if (inShowEpisodeCache.has(cacheKey)) return inShowEpisodeCache.get(cacheKey) ?? null;

  const store = (match: EpisodeTitleMatch | null) => {
    inShowEpisodeCache.set(cacheKey, match);
    return match;
  };

  try {
    const showRes = await fetch(tmdbUrl(`/tv/${tmdbShowId}`, { language: 'en-US' }), {
      headers: tmdbHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!showRes.ok) return store(null);
    const show = (await showRes.json()) as {
      name?: string;
      number_of_seasons?: number;
    };
    const seasonCount = Math.min(Math.max(0, Number(show.number_of_seasons) || 0), 40);
    if (seasonCount <= 0) return store(null);

    const allSeasons = Array.from({ length: seasonCount }, (_, i) => i + 1);
    const seasonNums =
      recentSeasons != null
        ? allSeasons.slice(Math.max(0, allSeasons.length - recentSeasons))
        : allSeasons;

    const scanSeasons = async (nums: number[]) => {
      const seasonPayloads = await Promise.all(
        nums.map(async (seasonNumber) => {
          try {
            const res = await fetch(
              tmdbUrl(`/tv/${tmdbShowId}/season/${seasonNumber}`, { language: 'en-US' }),
              { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
            );
            if (!res.ok) return [] as EpisodeTitleMatch[];
            const data = (await res.json()) as {
              episodes?: Array<{ name?: string; episode_number?: number; season_number?: number }>;
            };
            const out: EpisodeTitleMatch[] = [];
            for (const ep of data.episodes || []) {
              const name = (ep.name || '').trim();
              if (!name) continue;
              const similarity = titleSimilarity(q, name);
              if (similarity < minSim || similarity > MAX_TITLE_SIM) continue;
              const episodeNumber = ep.episode_number;
              if (!(episodeNumber && episodeNumber > 0)) continue;
              out.push({
                tmdbShowId,
                seasonNumber: ep.season_number || seasonNumber,
                episodeNumber,
                episodeName: name,
                similarity,
                seriesName: show.name || null,
              });
            }
            return out;
          } catch {
            return [] as EpisodeTitleMatch[];
          }
        })
      );
      return seasonPayloads.flat().sort((a, b) => {
        const partDelta =
          episodePartAlignmentScore(q, b.episodeName) - episodePartAlignmentScore(q, a.episodeName);
        return partDelta || b.similarity - a.similarity;
      });
    };

    let hits = await scanSeasons(seasonNums);
    // Catalog fast-path missed — fall back to full scan when we limited seasons.
    if (!hits.length && recentSeasons != null && recentSeasons < seasonCount) {
      hits = await scanSeasons(allSeasons);
    }
    if (!hits.length) return store(null);

    const best = hits[0];
    const ambiguous = hits.some(
      (h) =>
        h.similarity === best.similarity &&
        episodePartAlignmentScore(q, h.episodeName) ===
          episodePartAlignmentScore(q, best.episodeName) &&
        (h.seasonNumber !== best.seasonNumber || h.episodeNumber !== best.episodeNumber)
    );
    if (ambiguous) return store(null);
    return store(best);
  } catch {
    return store(null);
  }
}

/** TMDB watch-provider id for streaming apps (US flatrate). */
const TMDB_WATCH_PROVIDER_BY_APP: Record<string, number> = {
  max: 1899,
  netflix: 8,
  disney_plus: 337,
  hulu: 15,
  peacock: 386,
  paramount_plus: 531,
  prime_video: 9,
  apple_tv: 350,
};

type CatalogShow = { tmdbId: number; title: string };
const catalogShowCache = new TtlLruCache<CatalogShow[]>({
  maxEntries: 24,
  ttlMs: 6 * 60 * 60 * 1000,
});

async function listWatchProviderShows(providerId: number, pages = 5): Promise<CatalogShow[]> {
  const cacheKey = `prov:${providerId}:p${pages}`;
  if (catalogShowCache.has(cacheKey)) return catalogShowCache.get(cacheKey) || [];
  const out: CatalogShow[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= pages; page++) {
    try {
      const res = await fetch(
        tmdbUrl('/discover/tv', {
          language: 'en-US',
          watch_region: 'US',
          with_watch_providers: String(providerId),
          with_watch_monetization_types: 'flatrate',
          sort_by: 'popularity.desc',
          page: String(page),
        }),
        { headers: tmdbHeaders(), signal: AbortSignal.timeout(10000) }
      );
      if (!res.ok) break;
      const data = (await res.json()) as {
        results?: Array<{ id?: number; name?: string }>;
      };
      for (const r of data.results || []) {
        const id = Number(r.id);
        if (!(id > 0) || seen.has(id)) continue;
        seen.add(id);
        out.push({ tmdbId: id, title: (r.name || '').trim() || `Show ${id}` });
      }
    } catch {
      break;
    }
  }
  catalogShowCache.set(cacheKey, out);
  return out;
}

/**
 * Scan a streaming catalog (Max / Netflix / …) for episode-title hits.
 * Recent seasons first — Ghost Adventures S27 "Mountain of Madness (2)" lands quickly.
 */
async function findEpisodesInWatchCatalog(opts: {
  appName?: string | null;
  episodeTitle: string;
  minSim: number;
  excludeShowIds?: Set<number>;
  limitShows?: number;
  recentSeasons?: number;
}): Promise<EpisodeTitleMatch[]> {
  const { canonicalizeAppKey } = await import('./nowPlayingHistory.js');
  const appKey = canonicalizeAppKey(opts.appName);
  const providerId = TMDB_WATCH_PROVIDER_BY_APP[appKey];
  if (!providerId) return [];
  const shows = await listWatchProviderShows(providerId, 5);
  if (!shows.length) return [];

  const needles = episodeSearchNeedles(opts.episodeTitle);
  const exclude = opts.excludeShowIds || new Set<number>();
  const limit = opts.limitShows ?? 80;
  const recentSeasons = opts.recentSeasons ?? 4;
  const targets = shows.filter((s) => !exclude.has(s.tmdbId)).slice(0, limit);
  const hits: EpisodeTitleMatch[] = [];
  const concurrency = 6;
  const queryHasPart = episodePartNumber(opts.episodeTitle) != null;
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    const found = await Promise.all(
      batch.map(async (show) => {
        for (const needle of needles) {
          const match = await findEpisodeInShowByTitle(show.tmdbId, needle, {
            minSim: opts.minSim,
            recentSeasons,
          });
          if (match) return match;
        }
        return null;
      })
    );
    for (const m of found) {
      if (m) hits.push(m);
    }
    const hasPartAligned = hits.some(
      (h) => episodePartAlignmentScore(opts.episodeTitle, h.episodeName) > 0
    );
    // Keep scanning until a Part/(N)-aligned hit (e.g. GA "(2)" for cast "Part 2").
    // Other fuzzy shows (Simpsons bare title) still arrive via Wikidata in parallel.
    if (hasPartAligned) break;
    if (!queryHasPart && hits.length >= 8) break;
  }
  return hits.sort((a, b) => {
    const partDelta =
      episodePartAlignmentScore(opts.episodeTitle, b.episodeName) -
      episodePartAlignmentScore(opts.episodeTitle, a.episodeName);
    return partDelta || b.similarity - a.similarity;
  });
}

/** Prefer in-show TMDB scan when show id is known; else global episode-title resolve. */
async function resolveEpisodeProbe(opts: {
  episodeTitle: string;
  tmdbShowId?: number | null;
  seriesName?: string | null;
  minSim?: number;
}): Promise<EpisodeTitleMatch | null> {
  const episodeTitle = (opts.episodeTitle || '').trim();
  if (!episodeTitle) return null;
  const seriesName = (opts.seriesName || '').trim();
  if (seriesName && normalizeTitle(episodeTitle) === normalizeTitle(seriesName)) {
    return null;
  }
  const minSim = opts.minSim ?? MIN_TITLE_SIM;

  if (opts.tmdbShowId && opts.tmdbShowId > 0) {
    const inShow = await findEpisodeInShowByTitle(opts.tmdbShowId, episodeTitle, { minSim });
    if (inShow) return inShow;
  }
  return resolveEpisodeByTitle(episodeTitle, { minSim });
}

/** Part index from cast/catalog titles: "Part 2", "Pt. 2", "(2)". */
export function episodePartNumber(raw?: string | null): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m =
    s.match(/\b(?:part|pt\.?)\s*(\d{1,3})\b/i) ||
    s.match(/\((\d{1,3})\)\s*$/) ||
    s.match(/\[(\d{1,3})\]\s*$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Cast titles often use "Part 2" while TMDB stores "(2)" (and TVDB the reverse).
 * Keep the raw query, Part↔(N) variants, then the stripped base title.
 */
export function episodeSearchNeedles(raw: string): string[] {
  const q = (cleanSearchTitle(raw) || raw).trim();
  if (q.length < 2) return [];
  const out: string[] = [q];
  const part = episodePartNumber(q);
  const stripped = q
    .replace(/\s*[\(\[]?\s*(?:part|pt\.?|episode|ep\.?)\s*\d{1,3}\s*[\)\]]?\s*$/i, '')
    .replace(/\s*[\(\[]\d{1,3}[\)\]]\s*$/i, '')
    .replace(/\s+[IVXLC]{1,6}$/i, '')
    .replace(/\s*[:\-–—]\s*$/u, '')
    .trim();
  if (part != null && stripped.length >= 2) {
    for (const variant of [`${stripped} (${part})`, `${stripped} Part ${part}`]) {
      if (!out.some((x) => x.toLowerCase() === variant.toLowerCase())) out.push(variant);
    }
  }
  if (stripped.length >= 2 && stripped.toLowerCase() !== q.toLowerCase()) out.push(stripped);
  return out;
}

/** Prefer catalog rows whose Part/(N) matches the cast query. */
export function episodePartAlignmentScore(query: string, candidateName: string): number {
  const qPart = episodePartNumber(query);
  const cPart = episodePartNumber(candidateName);
  if (qPart == null) return 0;
  if (cPart === qPart) return 80;
  if (cPart != null && cPart !== qPart) return -120;
  // Query is Part 2 but candidate is bare "Mountain of Madness" (wrong show often).
  return -35;
}

async function resolveEpisodeCandidatesForQuery(
  query: string,
  minSim: number
): Promise<EpisodeTitleMatch[]> {
  const q = cleanSearchTitle(query) || query.trim();
  if (q.length < 2) return [];

  try {
    const candidates = await searchWikidataEpisodeCandidates(q, minSim);
    if (!candidates.length) return [];

    const resolved: EpisodeTitleMatch[] = [];
    for (const c of candidates.slice(0, 6)) {
      const imdb = await wikidataImdbId(c.id);
      if (imdb) {
        const ep = await tmdbEpisodeFromImdb(imdb);
        if (ep) {
          const similarity = Math.min(
            c.similarity,
            titleSimilarity(q, ep.name || c.label) || c.similarity
          );
          if (similarity >= minSim) {
            resolved.push({
              tmdbShowId: ep.showId,
              seasonNumber: ep.seasonNumber,
              episodeNumber: ep.episodeNumber,
              episodeName: ep.name || c.label,
              similarity,
            });
            continue;
          }
        }
      }

      const parsed = parseWikidataEpisodeDescription(c.description);
      if (!parsed) continue;
      const seriesHits = await searchTmdb('/search/tv', parsed.seriesHint);
      const typed = seriesHits.map((h) => ({ ...h, media_type: 'tv' as const }));
      const pick = pickBestHit(parsed.seriesHint, typed, 'tv', minSim);
      if (!pick || pick.hit.media_type !== 'tv') continue;
      resolved.push({
        tmdbShowId: pick.hit.id,
        seasonNumber: parsed.season,
        episodeNumber: parsed.episode,
        episodeName: c.label,
        similarity: c.similarity,
        seriesName: hitLabel(pick.hit) || parsed.seriesHint,
      });
    }

    const byKey = new Map<string, EpisodeTitleMatch>();
    for (const r of resolved) {
      const key = `${r.tmdbShowId}:${r.seasonNumber}:${r.episodeNumber}`;
      const prev = byKey.get(key);
      if (!prev || r.similarity > prev.similarity) byKey.set(key, r);
    }
    return [...byKey.values()].sort((a, b) => b.similarity - a.similarity);
  } catch {
    return [];
  }
}

/**
 * All episode-title candidates for Correct search (may span multiple shows).
 * Tries Part-stripped needles so "Mountain of Madness Part 2" still hits catalogs.
 */
export async function listEpisodeTitleCandidates(
  query: string,
  opts?: { minSim?: number }
): Promise<EpisodeTitleMatch[]> {
  const minSim = opts?.minSim ?? MIN_TITLE_SIM;
  const byKey = new Map<string, EpisodeTitleMatch>();
  for (const needle of episodeSearchNeedles(query)) {
    for (const r of await resolveEpisodeCandidatesForQuery(needle, minSim)) {
      const key = `${r.tmdbShowId}:${r.seasonNumber}:${r.episodeNumber}`;
      const prev = byKey.get(key);
      if (!prev || r.similarity > prev.similarity) byKey.set(key, r);
    }
  }
  return [...byKey.values()].sort((a, b) => b.similarity - a.similarity);
}

/**
 * When cast only has an episode title (no series), resolve via Wikidata → IMDB → TMDB.
 * Only returns a hit when a unique show/S/E matches in the accept band.
 */
export async function resolveEpisodeByTitle(
  query: string,
  opts?: { minSim?: number }
): Promise<EpisodeTitleMatch | null> {
  const minSim = opts?.minSim ?? MIN_TITLE_SIM;
  const q = cleanSearchTitle(query) || query.trim();
  if (q.length < 2) return null;

  const cacheKey = `${q.toLowerCase()}|${minSim}|needles`;
  if (episodeTitleCache.has(cacheKey)) return episodeTitleCache.get(cacheKey) ?? null;

  const store = (match: EpisodeTitleMatch | null) => {
    episodeTitleCache.set(cacheKey, match);
    return match;
  };

  try {
    const unique = await listEpisodeTitleCandidates(q, { minSim });
    if (!unique.length) return store(null);
    // Ambiguous across different shows/episodes — do not auto-accept.
    if (unique.length !== 1) {
      const shows = new Set(unique.map((u) => u.tmdbShowId));
      if (shows.size !== 1) return store(null);
      if (unique[0].similarity < 100 && unique[0].similarity <= (unique[1]?.similarity || 0)) {
        return store(null);
      }
    }
    return store(unique[0]);
  } catch {
    return store(null);
  }
}

type TmdbDetail = {
  id?: number;
  name?: string;
  title?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  first_air_date?: string;
  release_date?: string;
  vote_average?: number;
  /** Movie runtime (minutes). */
  runtime?: number;
  /** Typical episode length (minutes). */
  episode_run_time?: number[];
  genres?: Array<{ name?: string }>;
  images?: {
    logos?: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }>;
  };
};

function runtimeSecFromTmdb(
  kind: 'tv' | 'movie',
  detail: TmdbDetail,
  episodeRuntimeMin?: number | null
): number | null {
  if (typeof episodeRuntimeMin === 'number' && episodeRuntimeMin > 0) {
    return Math.round(episodeRuntimeMin * 60);
  }
  if (kind === 'movie' && typeof detail.runtime === 'number' && detail.runtime > 0) {
    return Math.round(detail.runtime * 60);
  }
  const typical = Array.isArray(detail.episode_run_time) ? detail.episode_run_time[0] : null;
  if (typeof typical === 'number' && typical > 0) return Math.round(typical * 60);
  return null;
}

async function fetchTmdbDetail(kind: 'tv' | 'movie', id: number): Promise<TmdbDetail | null> {
  const detailRes = await fetch(
    tmdbUrl(`/${kind}/${id}`, {
      language: 'en-US',
      append_to_response: 'images',
      include_image_language: 'en,null',
    }),
    { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
  );
  if (!detailRes.ok) return null;
  return (await detailRes.json()) as TmdbDetail;
}

async function buildMetaFromDetail(opts: {
  kind: 'tv' | 'movie';
  detail: TmdbDetail;
  searchQ: string;
  season: number | null;
  episode: number | null;
  matchScore?: number;
  source: 'tmdb' | 'override';
  fallbackPoster?: string | null;
  fallbackBackdrop?: string | null;
  fallbackOverview?: string | null;
}): Promise<NowPlayingMeta> {
  const { kind, detail, searchQ, season, episode, source } = opts;
  const yearRaw = detail.first_air_date || detail.release_date || '';
  const year = yearRaw.slice(0, 4) || null;
  const tmdbTitle = detail.name || detail.title || searchQ;

  let meta: NowPlayingMeta = {
    matched: true,
    confident: true,
    matchScore: opts.matchScore ?? 100,
    source,
    type: kind,
    tmdbId: detail.id,
    title: tmdbTitle,
    overview: detail.overview || opts.fallbackOverview || null,
    year,
    genres: (detail.genres || []).map((g) => g.name || '').filter(Boolean).slice(0, 4),
    rating: typeof detail.vote_average === 'number' ? Math.round(detail.vote_average * 10) / 10 : null,
    posterUrl: tmdbImg(detail.poster_path || opts.fallbackPoster, 'w500'),
    backdropUrl: tmdbImg(detail.backdrop_path || opts.fallbackBackdrop, 'w1280'),
    logoUrl: pickLogoUrl(detail.images?.logos),
    seasonNumber: season,
    episodeNumber: episode,
    runtimeSec: runtimeSecFromTmdb(kind, detail),
  };

  if (kind === 'tv' && season && episode && detail.id) {
    try {
      const epRes = await fetch(
        tmdbUrl(`/tv/${detail.id}/season/${season}/episode/${episode}`, { language: 'en-US' }),
        { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
      );
      if (epRes.ok) {
        const ep = (await epRes.json()) as {
          name?: string;
          overview?: string;
          still_path?: string | null;
          season_number?: number;
          episode_number?: number;
          runtime?: number | null;
        };
        meta = {
          ...meta,
          seasonNumber: ep.season_number ?? season,
          episodeNumber: ep.episode_number ?? episode,
          episodeName: ep.name || null,
          episodeOverview: ep.overview || null,
          episodeStillUrl: tmdbImg(ep.still_path, 'w780'),
          runtimeSec: runtimeSecFromTmdb(kind, detail, ep.runtime),
        };
      }
    } catch {
      // keep show-level meta
    }
  }

  return meta;
}

/** Following episode for binge / near-end prompts (wraps seasons via TMDB). */
export async function resolveNextTmdbEpisode(
  tmdbId: number,
  season: number,
  episode: number
): Promise<{ season: number; episode: number } | null> {
  if (!(tmdbId > 0 && season > 0 && episode > 0)) return null;
  try {
    const seasonRes = await fetch(
      tmdbUrl(`/tv/${tmdbId}/season/${season}`, { language: 'en-US' }),
      { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
    );
    if (seasonRes.ok) {
      const data = (await seasonRes.json()) as {
        episodes?: Array<{ episode_number?: number }>;
      };
      const nums = (data.episodes || [])
        .map((e) => Number(e.episode_number) || 0)
        .filter((n) => n > 0);
      const maxEp = nums.length ? Math.max(...nums) : 0;
      if (maxEp > 0 && episode < maxEp) {
        return { season, episode: episode + 1 };
      }
    }

    const showRes = await fetch(tmdbUrl(`/tv/${tmdbId}`, { language: 'en-US' }), {
      headers: tmdbHeaders(),
      signal: AbortSignal.timeout(8000),
    });
    if (!showRes.ok) return { season, episode: episode + 1 };
    const show = (await showRes.json()) as {
      seasons?: Array<{ season_number?: number; episode_count?: number }>;
    };
    const seasons = (show.seasons || [])
      .map((s) => Number(s.season_number) || 0)
      .filter((n) => n > 0)
      .sort((a, b) => a - b);
    const nextSeason = seasons.find((n) => n > season);
    if (nextSeason) return { season: nextSeason, episode: 1 };
    return { season, episode: episode + 1 };
  } catch {
    return { season, episode: episode + 1 };
  }
}

export type NowPlayingSearchHit = {
  tmdbId?: number;
  youtubeVideoId?: string;
  openLibraryKey?: string;
  audibleAsin?: string;
  absItemId?: string;
  musicBrainzId?: string;
  type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music';
  title: string;
  year: string | null;
  posterUrl: string | null;
  overview: string | null;
  source?: 'tmdb' | 'tvdb' | 'both' | 'youtube' | 'audiobook' | 'audible' | 'audiobookshelf' | 'musicbrainz';
  /** Channel (YouTube), author (audiobook), or artist (music). */
  subtitle?: string | null;
  /** When TVDB matched an episode name under this show. */
  matchedAs?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
};

async function resolveYoutubeForQuery(
  q: NowPlayingMetaQuery,
  searchQ: string,
  corrKey: string,
  dismissed: Set<string>
): Promise<NowPlayingMeta | null> {
  if (!config.youtube.apiKey) return null;
  const videoId = parseYoutubeVideoId(q.mediaContentId);
  if (videoId && !dismissed.has(`youtube:${videoId}`)) {
    const byId = await getYoutubeVideo(videoId);
    if (byId) return metaFromYoutubeVideo(byId, { matchScore: 100, source: 'youtube', corrKey });
  }
  if (!searchQ.trim()) return null;
  const hits = await searchYoutubeVideos(searchQ, 5);
  for (const hit of hits) {
    if (dismissed.has(`youtube:${hit.id}`)) continue;
    const sim = titleSimilarity(searchQ, hit.title);
    if (sim < 55 && hits.indexOf(hit) > 0) continue;
    return metaFromYoutubeVideo(hit, {
      matchScore: Math.max(sim, hits.indexOf(hit) === 0 ? 80 : sim),
      source: 'youtube',
      corrKey,
    });
  }
  return null;
}

async function attachShelfCandidate(
  meta: NowPlayingMeta,
  q: NowPlayingMetaQuery
): Promise<NowPlayingMeta> {
  if (meta.type !== 'audiobook') return meta;
  if (meta.absItemId) {
    const cover = absItemCoverApiPath(meta.absItemId, 480);
    if (cover) {
      return { ...meta, posterUrl: cover, backdropUrl: cover };
    }
    return meta;
  }
  const shelf = await findAbsShelfForSearchPick({
    pickTitle: meta.title,
    pickAuthor: meta.artist,
    pickAsin: meta.audibleAsin,
    contextTitle: q.title,
    contextArtist: q.artist,
    contextAlbum: q.album,
    contextDurationSec: q.durationSec,
    deviceName: q.deviceName,
  }).catch(() => null);
  if (!shelf) return meta;
  const cover = absItemCoverApiPath(shelf.item.id, 480);
  // ASIN exact, or very strong title/duration fuzzy (≥95) — already on the shelf.
  const autoBind = shelf.exact || shelf.score >= 95;
  // Prefer same-origin ABS art over Amazon/Audnexus URLs (those often 404 → black NP tile).
  if (autoBind) {
    return {
      ...meta,
      absItemId: shelf.item.id,
      posterUrl: cover || meta.posterUrl || null,
      backdropUrl: cover || meta.backdropUrl || null,
    };
  }
  // Title fuzzy: still use shelf cover for NP art; confirm before binding progress.
  return {
    ...meta,
    posterUrl: cover || meta.posterUrl || null,
    backdropUrl: cover || meta.backdropUrl || null,
    shelfCandidate: {
      absItemId: shelf.item.id,
      title: itemTitle(shelf.item),
      author: itemAuthor(shelf.item) || null,
      posterUrl: absItemCoverApiPath(shelf.item.id, 240) || null,
      score: shelf.score,
      matchedFrom: shelf.matchedFrom,
    },
  };
}

async function resolveAudiobookForQuery(
  q: NowPlayingMetaQuery,
  corrKey: string,
  dismissed: Set<string>
): Promise<NowPlayingMeta | null> {
  /** Auto-bind NP chrome only at ≥80; Correct search still uses lower matcher floors. */
  const AUTO_ACCEPT_SCORE = 80;
  const { chapter, label: chapterLabel } = chapterOpts(q.title);
  let asin = parseAudibleAsin(q.mediaContentId);
  const matchOpts = {
    title: q.title,
    artist: q.artist,
    album: q.album || q.seriesTitle,
    durationSec: q.durationSec,
    deviceName: q.deviceName,
  };

  // Prefer owned Audible library (ASIN + Amazon cover) over Open Library fuzz.
  if (!asin) {
    const library = await loadAudibleLibraryBooks();
    const hit = await matchAudibleLibraryBookWithChapters(library, matchOpts);
    if (hit && hit.score >= AUTO_ACCEPT_SCORE && !dismissed.has(`asin:${hit.book.asin}`)) {
      asin = hit.book.asin;
      const book = await getAudnexusBook(asin);
      if (book) {
        return metaFromAudnexusBook(book, {
          matchScore: Math.max(92, hit.score),
          source: 'audiobook',
          corrKey,
          chapter,
          chapterLabel,
        });
      }
      // Audnexus miss — still use library metadata + cover.
      return withAudiobookChapter(
        {
          matched: true,
          confident: true,
          matchScore: hit.score,
          source: 'audiobook',
          type: 'audiobook',
          audibleAsin: hit.book.asin,
          title: hit.book.title,
          artist: hit.book.author || null,
          posterUrl: hit.book.coverUrl,
          backdropUrl: hit.book.coverUrl,
          genres: hit.book.seriesName ? [hit.book.seriesName] : [],
          correction: correctionStatus(corrKey),
        },
        chapter,
        chapterLabel
      );
    }
  }

  if (asin && !dismissed.has(`asin:${asin}`)) {
    const book = await getAudnexusBook(asin);
    if (book) {
      return metaFromAudnexusBook(book, {
        matchScore: 100,
        source: 'audiobook',
        corrKey,
        chapter,
        chapterLabel,
      });
    }
    // Known ASIN but Audnexus failed — use library cover/title, never weak OL.
    const library = await loadAudibleLibraryBooks();
    const libBook = library.find((b) => b.asin === asin);
    if (libBook) {
      return withAudiobookChapter(
        {
          matched: true,
          confident: true,
          matchScore: 95,
          source: 'audiobook',
          type: 'audiobook',
          audibleAsin: asin,
          title: libBook.title,
          artist: libBook.author || null,
          posterUrl: libBook.coverUrl,
          backdropUrl: libBook.coverUrl,
          genres: libBook.seriesName ? [libBook.seriesName] : [],
          correction: correctionStatus(corrKey),
        },
        chapter,
        chapterLabel
      );
    }
    const absByAsin = await findAbsItemByAsin(asin);
    if (absByAsin) {
      const cover = absItemCoverApiPath(absByAsin.id, 480);
      return withAudiobookChapter(
        {
          matched: true,
          confident: true,
          matchScore: 94,
          source: 'audiobook',
          type: 'audiobook',
          audibleAsin: asin,
          absItemId: absByAsin.id,
          title: itemTitle(absByAsin),
          artist: itemAuthor(absByAsin) || null,
          overview: itemDescription(absByAsin),
          posterUrl: cover || null,
          backdropUrl: cover || null,
          correction: correctionStatus(corrKey),
        },
        chapter,
        chapterLabel
      );
    }
    return null;
  }

  // ABS library fuzzy match (title / duration) before Open Library.
  const absHit = await matchAbsLibraryItemWithChapters(matchOpts);
  if (
    absHit &&
    absHit.score >= AUTO_ACCEPT_SCORE &&
    !dismissed.has(`abs:${absHit.item.id}`)
  ) {
    const absAsin = parseAudibleAsin(absHit.item.media?.metadata?.asin || '');
    if (absAsin && !dismissed.has(`asin:${absAsin}`)) {
      const book = await getAudnexusBook(absAsin);
      if (book) {
        const meta = metaFromAudnexusBook(book, {
          matchScore: Math.max(90, absHit.score),
          source: 'audiobook',
          corrKey,
          chapter,
          chapterLabel,
        });
        meta.absItemId = absHit.item.id;
        const cover = absItemCoverApiPath(absHit.item.id, 480);
        if (cover) {
          meta.posterUrl = cover;
          meta.backdropUrl = cover;
        }
        return meta;
      }
    }
    const cover = absItemCoverApiPath(absHit.item.id, 480);
    return withAudiobookChapter(
      {
        matched: true,
        confident: true,
        matchScore: absHit.score,
        source: 'audiobook',
        type: 'audiobook',
        audibleAsin: absAsin || undefined,
        absItemId: absHit.item.id,
        title: itemTitle(absHit.item),
        artist: itemAuthor(absHit.item) || null,
        overview: itemDescription(absHit.item),
        posterUrl: cover || null,
        backdropUrl: cover || null,
        correction: correctionStatus(corrKey),
      },
      chapter,
      chapterLabel
    );
  }

  const searchQ = buildAudiobookSearchQuery({
    title: q.title,
    artist: q.artist,
    album: q.album || q.seriesTitle,
  });
  if (!searchQ.trim()) return null;
  const hits = await searchOpenLibraryBooks(searchQ, 8);
  for (const hit of hits) {
    if (dismissed.has(`audiobook:${hit.key}`)) continue;
    // Author-only OL is below auto-accept — skip silent bind.
    const authorOnly = Boolean(q.artist && searchQ === q.artist.trim());
    if (authorOnly) continue;
    const sim = titleSimilarity(searchQ, hit.title);
    // Audible cast without ASIN: require a strong Open Library title match —
    // weak hits (e.g. "Shape Water" → unrelated book) cause wrong NP chrome.
    const minSim = AUTO_ACCEPT_SCORE;
    if (sim < minSim) continue;
    let posterUrl = hit.coverUrl;
    let audibleAsin: string | undefined;
    // Prefer Audible / ABS covers when OL work has no art.
    if (!posterUrl) {
      const library = await loadAudibleLibraryBooks();
      const libHit = matchAudibleLibraryBook(library, {
        title: hit.title,
        artist: hit.author,
        durationSec: q.durationSec,
      });
      if (libHit && libHit.score >= AUTO_ACCEPT_SCORE) {
        posterUrl = libHit.book.coverUrl;
        audibleAsin = libHit.book.asin;
      }
    }
    const meta = metaFromOpenLibraryBook(hit, {
      matchScore: Math.max(sim, 80),
      source: 'audiobook',
      corrKey,
      chapter,
      chapterLabel,
    });
    if (audibleAsin) meta.audibleAsin = audibleAsin;
    if (posterUrl) {
      meta.posterUrl = posterUrl;
      meta.backdropUrl = posterUrl;
    }
    return meta;
  }
  return null;
}

type TvdbSearchItem = {
  type?: string;
  primary_type?: string;
  tvdb_id?: string | number;
  name?: string;
  year?: string;
  image_url?: string;
  overview?: string;
  remote_ids?: Array<{ id?: string; sourceName?: string; type?: number }>;
};

function tmdbIdFromTvdbRemoteIds(
  remoteIds: TvdbSearchItem['remote_ids']
): number | null {
  const hit = (remoteIds || []).find(
    (r) =>
      String(r.sourceName || '')
        .toLowerCase()
        .includes('themoviedb') || String(r.sourceName || '').toLowerCase() === 'tmdb'
  );
  const n = hit?.id != null ? Number(hit.id) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function tmdbIdFromTvdbExternal(
  tvdbId: number,
  kind: 'tv' | 'movie'
): Promise<number | null> {
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) return null;
  try {
    const res = await fetch(
      tmdbUrl(`/find/${tvdbId}`, { external_source: 'tvdb_id', language: 'en-US' }),
      { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) return null;
    const data = (await res.json()) as {
      tv_results?: Array<{ id?: number }>;
      movie_results?: Array<{ id?: number }>;
    };
    const id =
      kind === 'tv' ? data.tv_results?.[0]?.id : data.movie_results?.[0]?.id;
    return id && id > 0 ? id : null;
  } catch {
    return null;
  }
}

async function searchTvdbRaw(
  query: string,
  type?: 'episode' | 'series' | 'movie'
): Promise<TvdbSearchItem[]> {
  const token = await getTvdbToken();
  if (!token) return [];
  try {
    const params = new URLSearchParams({ query });
    if (type) params.set('type', type);
    const res = await fetch(`https://api4.thetvdb.com/v4/search?${params}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: TvdbSearchItem[] };
    return data.data || [];
  } catch {
    return [];
  }
}

async function resolveEpisodeToShow(
  token: string,
  episodeTvdbId: number
): Promise<{
  seriesTvdbId: number;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  episodeName: string | null;
  imageUrl: string | null;
  overview: string | null;
  year: string | null;
  remoteIds: TvdbSearchItem['remote_ids'];
} | null> {
  try {
    const res = await fetch(`https://api4.thetvdb.com/v4/episodes/${episodeTvdbId}/extended`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      data?: {
        name?: string;
        overview?: string;
        image?: string;
        seasonNumber?: number;
        number?: number;
        seriesId?: number;
        year?: string;
        seasons?: Array<{ seriesId?: number }>;
      };
    };
    const ep = body.data;
    const seriesId = ep?.seriesId || ep?.seasons?.[0]?.seriesId;
    if (!ep || !seriesId) return null;

    const seriesRes = await fetch(`https://api4.thetvdb.com/v4/series/${seriesId}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    });
    if (!seriesRes.ok) return null;
    const seriesBody = (await seriesRes.json()) as {
      data?: {
        name?: string;
        image?: string;
        year?: string;
        overview?: string;
        remoteIds?: TvdbSearchItem['remote_ids'];
      };
    };
    const series = seriesBody.data;
    if (!series?.name) return null;
    return {
      seriesTvdbId: seriesId,
      seriesName: series.name,
      seasonNumber: ep.seasonNumber && ep.seasonNumber > 0 ? ep.seasonNumber : null,
      episodeNumber: ep.number && ep.number > 0 ? ep.number : null,
      episodeName: ep.name || null,
      imageUrl: series.image || ep.image || null,
      overview: series.overview || ep.overview || null,
      year: series.year || ep.year || null,
      remoteIds: series.remoteIds,
    };
  } catch {
    return null;
  }
}

export async function searchNowPlayingTitles(
  query: string,
  opts?: {
    appName?: string | null;
    contentType?: string | null;
    mediaContentId?: string | null;
    artist?: string | null;
    album?: string | null;
    durationSec?: number | null;
    deviceName?: string | null;
    title?: string | null;
    /** Recent / Up Next TV shows to scan for episode-title hits (Max, Netflix, …). */
    seedShows?: Array<{ tmdbId: number; title?: string | null }>;
    /**
     * `episode` — Correct “Search episodes…” path: episode-title probes + catalog
     * scan only (no movie/music/YouTube noise).
     */
    mode?: 'default' | 'episode';
    /**
     * Correct / Identify modal — return title hits quickly. Deep episode catalog /
     * Wikidata / TVDB episode resolve only runs for Episodes mode (budgeted) or
     * background auto-enrich (interactive omitted).
     */
    interactive?: boolean;
  }
): Promise<NowPlayingSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const hasTmdb = Boolean(config.tmdb.apiKey || config.tmdb.accessToken);
  const hasTvdb = Boolean(config.tvdb.apiKey);
  const hasYoutube = Boolean(config.youtube.apiKey);
  if (!hasTmdb && !hasTvdb && !hasYoutube) {
    // Open Library still available with no keys.
  }

  const episodeMode = opts?.mode === 'episode';
  const interactive = Boolean(opts?.interactive);
  const scope = searchScopeForApp(opts?.appName, opts?.contentType, opts?.mediaContentId, {
    title: opts?.title,
    artist: opts?.artist,
    album: opts?.album,
    durationSec: opts?.durationSec,
    deviceName: opts?.deviceName,
  });
  const wantVideo = episodeMode || scope === 'all' || scope === 'video';
  const wantYoutube = !episodeMode && (scope === 'all' || scope === 'youtube' || scope === 'podcast');
  const wantAudiobook = !episodeMode && (scope === 'all' || scope === 'audiobook');
  const wantMusic = !episodeMode && (scope === 'all' || scope === 'music');
  const videoApp = episodeMode || scope === 'video';
  const episodeMinSim = videoApp || episodeMode ? VIDEO_MIN_TITLE_SIM : MIN_TITLE_SIM;
  // Titles modal: one needle. Episode / background enrich keep Part↔(N) variants.
  const episodeNeedles =
    wantVideo && (!interactive || episodeMode) ? episodeSearchNeedles(q) : [q];
  // Deep episode probes: Episodes tab, or background auto-match — never Titles tab.
  const wantDeepEpisode = wantVideo && (!interactive || episodeMode);

  const extras: NowPlayingSearchHit[] = [];
  const byKey = new Map<string, NowPlayingSearchHit>();
  const pushHit = (hit: NowPlayingSearchHit) => {
    if (!hit.title) return;
    if (hit.type === 'youtube' || hit.type === 'audiobook' || hit.type === 'music') {
      extras.push(hit);
      return;
    }
    if (!hit.tmdbId) return;
    const key =
      hit.type === 'tv' && hit.seasonNumber && hit.episodeNumber
        ? `tv:${hit.tmdbId}:s${hit.seasonNumber}e${hit.episodeNumber}`
        : `${hit.type}:${hit.tmdbId}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, hit);
      return;
    }
    if (hit.source === 'tvdb' && existing.source === 'tmdb') existing.source = 'both';
    else if (hit.source === 'tmdb' && existing.source === 'tvdb') existing.source = 'both';
    else if (hit.source === 'both') existing.source = 'both';
    if (hit.matchedAs && hit.seasonNumber && hit.episodeNumber) {
      existing.matchedAs = hit.matchedAs;
      existing.seasonNumber = hit.seasonNumber;
      existing.episodeNumber = hit.episodeNumber;
    } else if (!existing.matchedAs && hit.matchedAs) {
      existing.matchedAs = hit.matchedAs;
      existing.seasonNumber = hit.seasonNumber ?? existing.seasonNumber;
      existing.episodeNumber = hit.episodeNumber ?? existing.episodeNumber;
    }
    if (!existing.posterUrl && hit.posterUrl) existing.posterUrl = hit.posterUrl;
    if (!existing.overview && hit.overview) existing.overview = hit.overview;
  };

  const fastTasks: Promise<void>[] = [];
  const deepTasks: Promise<void>[] = [];

  if (wantVideo && hasTmdb && !episodeMode) {
    fastTasks.push(
      (async () => {
        // Default video search: show/movie multi + TV. Episode mode skips this noise.
        for (const needle of episodeNeedles) {
          const multi = await searchTmdb('/search/multi', needle);
          for (const h of multi) {
            if (h.media_type !== 'tv' && h.media_type !== 'movie') continue;
            if (videoApp && h.media_type === 'movie' && episodeNeedles.length > 1 && needle !== q) {
              continue;
            }
            pushHit({
              tmdbId: h.id,
              type: h.media_type,
              title: hitLabel(h),
              year: (h.first_air_date || h.release_date || '').slice(0, 4) || null,
              posterUrl: tmdbImg(h.poster_path, 'w185'),
              overview: h.overview || null,
              source: 'tmdb',
            });
          }
          if (videoApp) {
            const tvHits = await searchTmdb('/search/tv', needle);
            for (const h of tvHits) {
              pushHit({
                tmdbId: h.id,
                type: 'tv',
                title: hitLabel({ ...h, media_type: 'tv' }),
                year: (h.first_air_date || '').slice(0, 4) || null,
                posterUrl: tmdbImg(h.poster_path, 'w185'),
                overview: h.overview || null,
                source: 'tmdb',
              });
            }
          }
        }
      })()
    );
  }

  if (wantVideo && hasTvdb) {
    const tvdbTask = (async () => {
      const token = await getTvdbToken();
      if (!token) return;
      const resolveEpisodes = wantDeepEpisode;
      const maxItems = interactive ? (episodeMode ? 10 : 8) : 24;
      for (const needle of episodeNeedles) {
        const queries =
          resolveEpisodes && videoApp
            ? [searchTvdbRaw(needle, 'episode'), searchTvdbRaw(needle)]
            : [searchTvdbRaw(needle)];
        const itemSets = await Promise.all(queries);
        const seen = new Set<number>();
        const items = itemSets.flat().filter((item) => {
          const id = item.tvdb_id != null ? Number(item.tvdb_id) : NaN;
          if (!Number.isFinite(id) || id <= 0 || seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        const work = items.slice(0, maxItems).map(async (item) => {
          const rawType = String(item.type || item.primary_type || '').toLowerCase();
          const tvdbId = item.tvdb_id != null ? Number(item.tvdb_id) : NaN;
          if (!Number.isFinite(tvdbId) || tvdbId <= 0) return;

          if (rawType.includes('episode')) {
            if (!resolveEpisodes) return;
            const resolved = await resolveEpisodeToShow(token, tvdbId);
            if (!resolved) return;
            let tmdbId = tmdbIdFromTvdbRemoteIds(resolved.remoteIds);
            if (!tmdbId) tmdbId = await tmdbIdFromTvdbExternal(resolved.seriesTvdbId, 'tv');
            if (!tmdbId) return;
            const epLabel = [
              resolved.seasonNumber && resolved.episodeNumber
                ? `S${resolved.seasonNumber}E${resolved.episodeNumber}`
                : null,
              resolved.episodeName,
            ]
              .filter(Boolean)
              .join(' · ');
            pushHit({
              tmdbId,
              type: 'tv',
              title: resolved.seriesName,
              year: resolved.year ? String(resolved.year).slice(0, 4) : null,
              posterUrl: proxyMediaUrl(resolved.imageUrl),
              overview: resolved.overview,
              source: 'tvdb',
              matchedAs: epLabel || item.name || null,
              seasonNumber: resolved.seasonNumber,
              episodeNumber: resolved.episodeNumber,
            });
            return;
          }

          let kind: 'tv' | 'movie' | null = null;
          if (rawType.includes('series') || rawType === 'tv') kind = 'tv';
          else if (rawType.includes('movie')) kind = 'movie';
          if (!kind || !item.name) return;
          if (videoApp && kind === 'movie') return;

          let tmdbId = tmdbIdFromTvdbRemoteIds(item.remote_ids);
          if (!tmdbId) tmdbId = await tmdbIdFromTvdbExternal(tvdbId, kind);
          if (!tmdbId) return;

          pushHit({
            tmdbId,
            type: kind,
            title: item.name,
            year: item.year ? String(item.year).slice(0, 4) : null,
            posterUrl: proxyMediaUrl(item.image_url || null),
            overview: item.overview || null,
            source: 'tvdb',
          });
        });
        await Promise.all(work);
      }
    })();
    // Series/movie TVDB is fast enough for Titles; episode resolve stays deep.
    if (wantDeepEpisode && episodeMode) deepTasks.push(tvdbTask);
    else fastTasks.push(tvdbTask);
  }

  // Episode-title → show (Wikidata/IMDB/TMDB) — all candidates for Correct, not unique-only.
  if (wantDeepEpisode && hasTmdb) {
    deepTasks.push(
      (async () => {
        const epMatches = await listEpisodeTitleCandidates(q, { minSim: episodeMinSim });
        const limit = interactive ? 6 : 12;
        // Keep multiple Wikidata/TMDB episode fuzzy hits visible in Correct search.
        for (const epMatch of epMatches.slice(0, limit)) {
          const detail = await fetchTmdbDetail('tv', epMatch.tmdbShowId);
          if (!detail?.id) continue;
          const epLabel = [
            `S${epMatch.seasonNumber}E${epMatch.episodeNumber}`,
            epMatch.episodeName,
          ]
            .filter(Boolean)
            .join(' · ');
          pushHit({
            tmdbId: detail.id,
            type: 'tv',
            title: detail.name || epMatch.seriesName || q,
            year: (detail.first_air_date || '').slice(0, 4) || null,
            posterUrl: tmdbImg(detail.poster_path, 'w185'),
            overview: detail.overview || null,
            source: 'tmdb',
            matchedAs: epLabel,
            seasonNumber: epMatch.seasonNumber,
            episodeNumber: epMatch.episodeNumber,
          });
        }
      })()
    );
  }

  // Max / Netflix: scan recent + Up Next shows, then the app's TMDB catalog
  // (recent seasons) so episode-only casts like Ghost Adventures "Mountain of
  // Madness Part 2" resolve without a prior Correct pin.
  if (wantDeepEpisode && videoApp && hasTmdb) {
    deepTasks.push(
      (async () => {
        const seenShows = new Set<number>();
        const pushEpisode = async (epMatch: EpisodeTitleMatch, fallbackTitle?: string) => {
          const detail = await fetchTmdbDetail('tv', epMatch.tmdbShowId);
          if (!detail?.id) return;
          const epLabel = [
            `S${epMatch.seasonNumber}E${epMatch.episodeNumber}`,
            epMatch.episodeName,
          ]
            .filter(Boolean)
            .join(' · ');
          pushHit({
            tmdbId: detail.id,
            type: 'tv',
            title: detail.name || fallbackTitle || q,
            year: (detail.first_air_date || '').slice(0, 4) || null,
            posterUrl: tmdbImg(detail.poster_path, 'w185'),
            overview: detail.overview || null,
            source: 'tmdb',
            matchedAs: epLabel,
            seasonNumber: epMatch.seasonNumber,
            episodeNumber: epMatch.episodeNumber,
          });
        };

        const seeds = interactive
          ? (opts?.seedShows || []).slice(0, 8)
          : opts?.seedShows || [];
        for (const seed of seeds) {
          const id = Number(seed.tmdbId);
          if (!(id > 0) || seenShows.has(id)) continue;
          seenShows.add(id);
          for (const needle of episodeNeedles) {
            const epMatch = await findEpisodeInShowByTitle(id, needle, {
              minSim: episodeMinSim,
              recentSeasons: interactive ? 3 : undefined,
            });
            if (!epMatch) continue;
            await pushEpisode(epMatch, seed.title || undefined);
            break;
          }
        }

        const catalogHits = await findEpisodesInWatchCatalog({
          appName: opts?.appName,
          episodeTitle: q,
          minSim: episodeMinSim,
          excludeShowIds: seenShows,
          limitShows: interactive ? 24 : 100,
          recentSeasons: interactive ? 2 : 4,
        });
        // Surface several fuzzy episode alternatives (not only the top pick).
        for (const epMatch of catalogHits.slice(0, interactive ? 4 : 8)) {
          seenShows.add(epMatch.tmdbShowId);
          await pushEpisode(epMatch, epMatch.seriesName || undefined);
        }
      })()
    );
  }

  if (wantYoutube && hasYoutube) {
    fastTasks.push(
      (async () => {
        const videos = await searchYoutubeVideos(q, 6);
        for (const v of videos) {
          pushHit({
            youtubeVideoId: v.id,
            type: 'youtube',
            title: v.title,
            year: null,
            posterUrl: v.thumbnailUrl,
            overview: v.description || null,
            source: 'youtube',
            subtitle: v.channelTitle || null,
          });
        }
      })()
    );
  }

  if (wantAudiobook) {
    fastTasks.push(
      (async () => {
        const shelf = await searchAbsLibrary(q, 8, {
          durationSec: opts?.durationSec,
          artist: opts?.artist,
          deviceName: opts?.deviceName,
        });
        for (const hit of shelf) {
          const asin = parseAudibleAsin(hit.item.media?.metadata?.asin || '') || undefined;
          pushHit({
            absItemId: hit.item.id,
            audibleAsin: asin,
            type: 'audiobook',
            title: itemTitle(hit.item),
            year: hit.item.media?.metadata?.publishedYear || null,
            posterUrl: absItemCoverApiPath(hit.item.id, 240) || null,
            overview: itemDescription(hit.item),
            source: 'audiobookshelf',
            subtitle: itemAuthor(hit.item) || null,
            matchedAs: hit.matchedAs || null,
          });
        }
      })()
    );

    fastTasks.push(
      (async () => {
        const audible = await searchAudibleLibraryBooks(q, 8, {
          durationSec: opts?.durationSec,
          artist: opts?.artist,
          deviceName: opts?.deviceName,
        });
        for (const hit of audible) {
          const b = hit.book;
          pushHit({
            audibleAsin: b.asin,
            type: 'audiobook',
            title: b.title,
            year: null,
            posterUrl: b.coverUrl,
            overview: b.subtitle || null,
            source: 'audible',
            subtitle: b.author || null,
            matchedAs: hit.matchedAs || null,
          });
        }
      })()
    );

    fastTasks.push(
      (async () => {
        const books = await searchOpenLibraryBooks(q, 6);
        for (const b of books) {
          pushHit({
            openLibraryKey: b.key,
            type: 'audiobook',
            title: b.title,
            year: b.year,
            posterUrl: b.coverUrl,
            overview: b.overview,
            source: 'audiobook',
            subtitle: b.author,
          });
        }
      })()
    );
  }

  if (wantMusic) {
    fastTasks.push(
      (async () => {
        const albums = await searchMusicBrainzReleaseGroups(q, 8);
        for (const a of albums) {
          pushHit({
            musicBrainzId: a.id,
            type: 'music',
            title: a.title,
            year: a.year,
            posterUrl: a.posterUrl,
            overview: a.overview,
            source: 'musicbrainz',
            subtitle: a.artist,
            matchedAs: a.primaryType || null,
          });
        }
      })()
    );
  }

  await Promise.all(fastTasks);
  if (deepTasks.length) {
    if (interactive) {
      // Episodes tab: don't leave the modal on Searching… for a full catalog walk.
      const budgetMs = 2800;
      await Promise.race([
        Promise.allSettled(deepTasks),
        new Promise<void>((resolve) => setTimeout(resolve, budgetMs)),
      ]);
    } else {
      await Promise.all(deepTasks);
    }
  }

  const qLower = q.toLowerCase();
  const score = (h: NowPlayingSearchHit) => {
    let s = 0;
    const t = h.title.toLowerCase();
    if (t === qLower) s += 100;
    else if (t.startsWith(qLower)) s += 40;
    else if (t.includes(qLower)) s += 15;
    if (h.matchedAs && h.seasonNumber && h.episodeNumber) {
      // Video apps (Max): episode rows beat bare show/movie titles.
      s += videoApp ? 220 : 50;
      const epName = (h.matchedAs || '').replace(/^S\d+E\d+\s*[·\-–—]?\s*/i, '').trim();
      if (epName) {
        s += titleSimilarity(q, epName);
        s += episodePartAlignmentScore(q, epName);
      }
    } else if (h.matchedAs) {
      s += 50;
    }
    if (videoApp && h.type === 'movie') s -= 40;
    if (h.source === 'both') s += 20;
    if (h.source === 'audiobookshelf') s += 42;
    if (h.source === 'audible') s += 35;
    if (h.source === 'audiobook') s += 6;
    if (h.source === 'musicbrainz') s += 28;
    if (h.posterUrl) s += 10;
    if (h.source === 'tvdb') s += 5;
    if (h.source === 'youtube') s += 8;
    return s;
  };

  const ranked = [...byKey.values(), ...extras].sort((a, b) => score(b) - score(a));
  if (!episodeMode) return ranked.slice(0, 24);
  // Episode search path: S/E rows first, then bare TV shows (for picking a series).
  const withEp = ranked.filter(
    (h) => h.type === 'tv' && h.seasonNumber && h.episodeNumber && h.matchedAs
  );
  const showsOnly = ranked.filter(
    (h) => h.type === 'tv' && !(h.seasonNumber && h.episodeNumber)
  );
  const seen = new Set<string>();
  const out: NowPlayingSearchHit[] = [];
  for (const h of [...withEp, ...showsOnly]) {
    const key =
      h.seasonNumber && h.episodeNumber
        ? `tv:${h.tmdbId}:s${h.seasonNumber}e${h.episodeNumber}`
        : `tv:${h.tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(h);
    if (out.length >= 24) break;
  }
  return out;
}

function slimMetaSuggestion(hit: NowPlayingSearchHit): NonNullable<NowPlayingMeta['suggestions']>[number] {
  return {
    tmdbId: hit.tmdbId,
    type: hit.type,
    title: hit.title,
    year: hit.year,
    posterUrl: hit.posterUrl,
    overview: hit.overview,
    matchedAs: hit.matchedAs,
    seasonNumber: hit.seasonNumber,
    episodeNumber: hit.episodeNumber,
    source: hit.source,
  };
}

/**
 * Known streaming app with no confident match — attach search hits + soft poster
 * so NP chrome is never empty black while Correct stays open.
 */
async function collectVideoSeedShows(
  q: NowPlayingMetaQuery
): Promise<Array<{ tmdbId: number; title?: string | null }>> {
  const seedShows: Array<{ tmdbId: number; title?: string | null }> = [];
  const seen = new Set<number>();
  const add = (tmdbId?: number | null, title?: string | null) => {
    const id = Number(tmdbId);
    if (!(id > 0) || seen.has(id)) return;
    seen.add(id);
    seedShows.push({ tmdbId: id, title });
  };
  try {
    const { listAppRecents } = await import('./nowPlayingHistory.js');
    const username = (q.username || '').trim();
    if (username && q.appName) {
      for (const r of listAppRecents(username, q.appName)) {
        if (r.type === 'tv') add(r.tmdbId, r.title);
      }
    }
  } catch {
    /* optional */
  }
  try {
    // Dynamic import — upNext route imports this module for cache invalidation.
    const { listUpNextItems } = await import('../routes/upNext.js');
    for (const item of listUpNextItems()) {
      if (item.watched || item.type !== 'tv') continue;
      add(item.tmdbId, item.title);
      if (seedShows.length >= 16) break;
    }
  } catch {
    /* optional */
  }
  return seedShows;
}

async function unmatchedKnownVideoMeta(opts: {
  corr: NowPlayingMeta['correction'];
  q: NowPlayingMetaQuery;
  seeds: string[];
}): Promise<NowPlayingMeta> {
  const seen = new Set<string>();
  const suggestions: NonNullable<NowPlayingMeta['suggestions']> = [];
  const seedShows = await collectVideoSeedShows(opts.q);
  for (const seed of opts.seeds) {
    const q = seed.trim();
    if (q.length < 2) continue;
    try {
      const hits = await searchNowPlayingTitles(q, {
        appName: opts.q.appName,
        contentType: opts.q.contentType,
        mediaContentId: opts.q.mediaContentId,
        artist: opts.q.artist,
        album: opts.q.album,
        durationSec: opts.q.durationSec,
        deviceName: opts.q.deviceName,
        title: opts.q.title,
        seedShows: seedShows.length ? seedShows : undefined,
      });
      for (const h of hits) {
        if (h.type !== 'tv' && h.type !== 'movie') continue;
        const key =
          h.tmdbId && h.seasonNumber && h.episodeNumber
            ? `tmdb:${h.tmdbId}:s${h.seasonNumber}e${h.episodeNumber}`
            : h.tmdbId
              ? `tmdb:${h.tmdbId}`
              : `title:${h.title.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        suggestions.push(slimMetaSuggestion(h));
        if (suggestions.length >= 8) break;
      }
    } catch {
      /* best-effort */
    }
    if (suggestions.length >= 8) break;
  }

  const soft = suggestions.find((s) => s.posterUrl) || suggestions[0];
  return {
    matched: false,
    confident: false,
    correction: opts.corr,
    suggestions: suggestions.length ? suggestions : undefined,
    error: suggestions.length ? 'unmatched_suggestions' : 'unmatched',
    // Soft art only — no tmdbId so Correct treats this as unmatched.
    ...(soft?.posterUrl
      ? {
          posterUrl: soft.posterUrl,
          title: soft.title,
          type: soft.type === 'tv' || soft.type === 'movie' ? soft.type : undefined,
          overview: soft.overview,
          year: soft.year,
        }
      : {}),
  };
}

/**
 * Accept a unique TVDB/TMDB episode→show search hit when episode (or show) similarity ≥ minSim.
 */
export function acceptUniqueEpisodeSearchHit(
  query: string,
  hits: NowPlayingSearchHit[],
  minSim: number
): EpisodeTitleMatch | null {
  const epHits = hits.filter(
    (h) =>
      h.type === 'tv' &&
      h.tmdbId &&
      h.seasonNumber &&
      h.episodeNumber &&
      h.matchedAs
  );
  if (!epHits.length) return null;
  const scored = epHits.map((h) => {
    const epName = (h.matchedAs || '').replace(/^S\d+E\d+\s*[·\-–—]?\s*/i, '').trim();
    const epSim = epName ? titleSimilarity(query, epName) : 0;
    const showSim = titleSimilarity(query, h.title);
    return { h, similarity: Math.max(epSim, showSim) };
  });
  const band = scored
    .filter((x) => x.similarity >= minSim)
    .sort((a, b) => b.similarity - a.similarity);
  if (!band.length) return null;
  const best = band[0];
  const shows = new Set(band.map((b) => b.h.tmdbId));
  if (shows.size !== 1) {
    // Ambiguous across shows — only accept if the leader is clearly ahead.
    if (band.length > 1 && best.similarity <= (band[1]?.similarity || 0)) return null;
    if (shows.size > 1 && best.similarity < 100) return null;
  }
  return {
    tmdbShowId: best.h.tmdbId!,
    seasonNumber: best.h.seasonNumber!,
    episodeNumber: best.h.episodeNumber!,
    episodeName: best.h.matchedAs || best.h.title,
    similarity: best.similarity,
    seriesName: best.h.title,
  };
}

export async function resolveNowPlayingMeta(q: NowPlayingMetaQuery): Promise<NowPlayingMeta> {
  const hasTmdb = Boolean(config.tmdb.apiKey || config.tmdb.accessToken);
  const hasYoutube = Boolean(config.youtube.apiKey);
  const youtubeLike = isYoutubeApp(q.appName, q.contentType);
  const audiobookLike = isAudiobookApp(q.appName, q.contentType, {
    mediaContentId: q.mediaContentId,
    title: q.title,
    artist: q.artist,
    album: q.album || q.seriesTitle,
    durationSec: q.durationSec,
    deviceName: q.deviceName,
  });
  const musicLike =
    !audiobookLike &&
    isMusicCast({
      appName: q.appName,
      contentType: q.contentType,
      mediaContentId: q.mediaContentId,
    });
  const videoIdHint = parseYoutubeVideoId(q.mediaContentId);
  const audibleAsin = parseAudibleAsin(q.mediaContentId);

  const titleRaw = decodeMediaText(q.title || '');
  const seriesRaw = decodeMediaText(q.seriesTitle || '');
  const titleIsPlaceholder = isPlaceholderCastTitle(titleRaw, q.appName);
  const usableTitle = titleIsPlaceholder ? '' : titleRaw;

  let season = q.season && q.season > 0 ? q.season : null;
  let episode = q.episode && q.episode > 0 ? q.episode : null;
  const fromTitle = parseSeasonEpisode(`${seriesRaw} ${titleRaw}`);
  if (fromTitle) {
    season = season || fromTitle.season;
    episode = episode || fromTitle.episode;
  }
  const audiobookChapter = audiobookLike ? parseAudiobookChapter(titleRaw) : null;
  if (audiobookChapter && !episode) episode = audiobookChapter;

  const searchQ = cleanSearchTitle(seriesRaw || usableTitle) || usableTitle || seriesRaw;
  // Music casts must never inherit TV bias from album names / track numbers.
  const typeHint = musicLike
    ? 'unknown'
    : mediaTypeHint(q.contentType, seriesRaw, q.appName, season, episode);
  const prefer: 'tv' | 'movie' | null =
    typeHint === 'unknown' ? null : typeHint;

  let presenceGeneration =
    q.presenceGeneration && q.presenceGeneration > 0 ? q.presenceGeneration : null;
  if (q.entityId) {
    const noted = noteNativeAppPresence({
      entityId: q.entityId,
      appName: q.appName,
      present: true,
    });
    if (noted.generation > 0) presenceGeneration = noted.generation;
  }

  const corrKey = castCorrectionKey({ ...q, presenceGeneration });
  const username = q.username || null;
  const bookFingerprint = audiobookLike
    ? audiobookBookFingerprint({
        mediaContentId: q.mediaContentId,
        title: titleRaw,
        album: q.album,
        seriesTitle: seriesRaw,
        artist: q.artist,
        durationSec: q.durationSec,
      })
    : '';
  let overrideEarly = getOverride(corrKey, username, {
    bookFingerprint: bookFingerprint || null,
  });
  // Recover Correct from ASIN memory when cast has no media_content_id yet.
  // Bluetooth speaker casts: only if stored override fingerprint matches live signal.
  if (audiobookLike && (!overrideEarly || overrideEarly.type !== 'audiobook') && !audibleAsin) {
    const btCast = looksLikeBluetoothAudiobookCast({
      appName: q.appName,
      contentType: q.contentType,
      mediaContentId: q.mediaContentId,
      title: q.title,
      artist: q.artist,
      album: q.album || q.seriesTitle,
      durationSec: q.durationSec,
      deviceName: q.deviceName,
    });
    try {
      const library = await loadAudibleLibraryBooks();
      const hit = matchAudibleLibraryBook(library, {
        title: q.title,
        artist: q.artist,
        album: q.album || q.seriesTitle,
        durationSec: q.durationSec,
        deviceName: q.deviceName,
      });
      if (hit && hit.score >= 80) {
        const byAsin = getOverride(`asin:${hit.book.asin}`, username);
        if (byAsin?.type === 'audiobook') {
          if (
            !btCast ||
            !bookFingerprint ||
            bookFingerprint === 'unknown' ||
            audiobookOverrideMatchesFingerprint(byAsin, bookFingerprint)
          ) {
            overrideEarly = byAsin;
          }
        }
      }
    } catch {
      /* best-effort */
    }
  }
  const corr = correctionStatus(corrKey, username);
  // Prefer resolved override for status badge when session key lagged.
  if (overrideEarly && !corr.override) {
    corr.hasOverride = true;
    corr.override = overrideEarly;
  }
  // App-name titles (Roku Hulu/YouTube) are not searchable — but a Correct
  // override on this session must still resolve. Check that before no_title.
  if (
    !usableTitle &&
    !seriesRaw &&
    !videoIdHint &&
    !audibleAsin &&
    !overrideEarly &&
    !youtubeLike &&
    !(audiobookLike && q.artist) &&
    !(musicLike && (q.artist || q.album))
  ) {
    return { matched: false, error: 'no_title', correction: corr };
  }
  const castSeason = season;
  const castEpisode = episode;
  const fingerprint = nativeContentFingerprint({
    title: titleRaw,
    seriesTitle: seriesRaw,
    season: castSeason,
    episode: castEpisode,
    mediaContentId: q.mediaContentId,
    presenceGeneration,
  });
  // Pin sticky S/E during a native episode; re-stick only on episode-change events.
  if (overrideEarly?.seasonNumber && overrideEarly?.episodeNumber) {
    const change = detectNativeEpisodeChange({
      override: overrideEarly,
      castSeason,
      castEpisode,
      fingerprint,
    });
    if (
      (change === 'se_advance' || change === 'fingerprint_change') &&
      castSeason &&
      castEpisode &&
      overrideEarly.tmdbId &&
      (overrideEarly.type === 'tv' || overrideEarly.type === 'movie')
    ) {
      season = castSeason;
      episode = castEpisode;
      try {
        setEpisodeOverride(corrKey, {
          tmdbId: overrideEarly.tmdbId,
          type: overrideEarly.type,
          title: overrideEarly.title,
          seasonNumber: castSeason,
          episodeNumber: castEpisode,
          contentFingerprint: fingerprint,
          mediaContentId: q.mediaContentId,
        }, username);
      } catch {
        /* keep resolving with cast S/E */
      }
    } else if (change === 'fingerprint_change' && !(castSeason && castEpisode)) {
      // Title/id flipped but no S/E yet — drop sticky numbers so enrichment can catch up.
      season = castSeason;
      episode = castEpisode;
    } else {
      season = overrideEarly.seasonNumber;
      episode = overrideEarly.episodeNumber;
    }
  }
  const cacheKey = [
    CACHE_VER,
    username || '',
    corrKey,
    searchQ.toLowerCase(),
    (q.artist || '').toLowerCase(),
    (q.album || '').toLowerCase(),
    typeof q.durationSec === 'number' && q.durationSec > 0
      ? `dur:${Math.round(q.durationSec)}`
      : '',
    typeHint,
    season || '',
    episode || '',
    videoIdHint || '',
    audibleAsin || '',
    presenceGeneration ? `pres:${presenceGeneration}` : '',
    youtubeLike ? 'yt' : '',
    audiobookLike ? 'ab' : '',
    musicLike ? 'mu' : '',
    corr.hasOverride
      ? `ov:${corr.override?.type}:${corr.override?.tmdbId || ''}:${corr.override?.youtubeVideoId || ''}:${corr.override?.openLibraryKey || ''}:${corr.override?.audibleAsin || ''}:${corr.override?.absItemId || ''}:${corr.override?.musicBrainzId || ''}:s${corr.override?.seasonNumber || ''}:e${corr.override?.episodeNumber || ''}`
      : '',
    corr.dismissedCount ? `d:${corr.dismissedCount}` : '',
  ].join('|');

  const cached = metaCache.get(cacheKey);
  if (cached) {
    return { ...cached, correction: corr };
  }

  try {
    const override =
      musicLike && overrideEarly && overrideEarly.type !== 'music' ? null : overrideEarly;
    const dismissed = getDismissedIds(corrKey, username);

    const episodeProbe =
      cleanSearchTitle(titleRaw) ||
      (!seriesRaw ? cleanSearchTitle(searchQ) || searchQ : '') ||
      '';

    const videoScopeEarly = searchScopeForApp(q.appName, q.contentType, q.mediaContentId, {
      title: titleRaw,
      artist: q.artist,
      album: q.album,
      durationSec: q.durationSec,
      deviceName: q.deviceName,
    });
    const knownVideoAppEarly =
      videoScopeEarly === 'video' && Boolean((q.appName || '').trim());
    const videoMinSim = knownVideoAppEarly ? VIDEO_MIN_TITLE_SIM : MIN_TITLE_SIM;

    const persistEpisodeOnOverride = (epMatch: EpisodeTitleMatch) => {
      // So Pi / restarts keep S/E even if later lookups fail.
      try {
        setEpisodeOverride(corrKey, {
          tmdbId: epMatch.tmdbShowId,
          type: 'tv',
          title: epMatch.seriesName || overrideEarly?.title || undefined,
          seasonNumber: epMatch.seasonNumber,
          episodeNumber: epMatch.episodeNumber,
        }, username);
      } catch {
        /* ignore persistence errors */
      }
    };

    const applyEpisodeMatch = async (
      epMatch: EpisodeTitleMatch,
      source: 'tmdb' | 'override' = 'tmdb'
    ): Promise<NowPlayingMeta | null> => {
      if (!hasTmdb) return null;
      if (dismissed.has(`tv:${epMatch.tmdbShowId}`)) return null;
      const detail = await fetchTmdbDetail('tv', epMatch.tmdbShowId);
      if (!detail) return null;
      const meta = await buildMetaFromDetail({
        kind: 'tv',
        detail,
        searchQ: detail.name || searchQ,
        season: season || epMatch.seasonNumber,
        episode: episode || epMatch.episodeNumber,
        matchScore: Math.round(epMatch.similarity),
        source,
      });
      meta.correction = correctionStatus(corrKey, username);
      metaCache.set(cacheKey, meta);
      return meta;
    };

    if (override?.type === 'youtube' && override.youtubeVideoId) {
      if (!dismissed.has(`youtube:${override.youtubeVideoId}`)) {
        const sticky = override.posterUrl || youtubeHqThumbUrl(override.youtubeVideoId);
        if (hasYoutube) {
          const video = await getYoutubeVideo(override.youtubeVideoId);
          if (video) {
            const meta = metaFromYoutubeVideo(video, {
              matchScore: 100,
              source: 'override',
              corrKey,
              username,
              stickyPoster: sticky,
            });
            metaCache.set(cacheKey, meta);
            return meta;
          }
        }
        const meta = metaFromYoutubeOverride(
          {
            youtubeVideoId: override.youtubeVideoId,
            title: override.title,
            posterUrl: sticky,
          },
          { corrKey, username }
        );
        metaCache.set(cacheKey, meta);
        return meta;
      }
    }

    if (override?.type === 'music' && override.musicBrainzId) {
      if (!dismissed.has(`musicbrainz:${override.musicBrainzId}`)) {
        const album = await getMusicBrainzReleaseGroup(override.musicBrainzId);
        if (album) {
          const meta = metaFromMusicRelease(album, {
            matchScore: 100,
            source: 'override',
            corrKey,
            username,
            stickyPoster: override.posterUrl || null,
          });
          metaCache.set(cacheKey, meta);
          return meta;
        }
        if (override.title) {
          const poster = override.posterUrl || null;
          const meta: NowPlayingMeta = {
            matched: true,
            confident: true,
            matchScore: 100,
            source: 'override',
            type: 'music',
            musicBrainzId: override.musicBrainzId,
            title: override.title,
            posterUrl: poster,
            backdropUrl: poster,
            correction: corr,
          };
          metaCache.set(cacheKey, meta);
          return meta;
        }
      }
    }

    if (override?.type === 'audiobook') {
      const ch = chapterOpts(titleRaw);
      const stickyPoster = override.posterUrl || null;
      if (override.absItemId && !dismissed.has(`abs:${override.absItemId}`)) {
        const absItem = await getAbsLibraryItem(override.absItemId);
        if (absItem) {
          const meta = metaFromAbsLibraryItem(absItem, {
            matchScore: 100,
            source: 'override',
            corrKey,
            username,
            chapter: ch.chapter ?? audiobookChapter,
            chapterLabel: ch.label,
            stickyPoster,
          });
          metaCache.set(cacheKey, meta);
          return meta;
        }
      }
      if (override.audibleAsin && !dismissed.has(`asin:${override.audibleAsin}`)) {
        const book = await getAudnexusBook(override.audibleAsin);
        if (book) {
          let meta = metaFromAudnexusBook(book, {
            matchScore: 100,
            source: 'override',
            corrKey,
            chapter: ch.chapter ?? audiobookChapter,
            chapterLabel: ch.label,
          });
          meta = await enrichAudiobookCoverArt(meta, {
            title: book.title || override.title,
            artist: book.author,
            asin: override.audibleAsin,
            fallbackPosterUrl: stickyPoster,
          });
          metaCache.set(cacheKey, meta);
          return meta;
        }
        // Audnexus miss — library / ABS cover still beats a blank override.
        const library = await loadAudibleLibraryBooks();
        const libBook = library.find((b) => b.asin === override.audibleAsin);
        if (libBook) {
          let meta = withAudiobookChapter(
            {
              matched: true,
              confident: true,
              matchScore: 100,
              source: 'override',
              type: 'audiobook',
              audibleAsin: override.audibleAsin,
              title: libBook.title || override.title || 'Audiobook',
              artist: libBook.author || null,
              posterUrl: libBook.coverUrl || stickyPoster,
              backdropUrl: libBook.coverUrl || stickyPoster,
              genres: libBook.seriesName ? [libBook.seriesName] : [],
              correction: corr,
            },
            ch.chapter ?? audiobookChapter,
            ch.label
          );
          meta = await enrichAudiobookCoverArt(meta, {
            title: meta.title,
            artist: meta.artist,
            asin: override.audibleAsin,
            fallbackPosterUrl: stickyPoster,
          });
          metaCache.set(cacheKey, meta);
          return meta;
        }
      }
      if (override.openLibraryKey && !dismissed.has(`audiobook:${override.openLibraryKey}`)) {
        const book = await getOpenLibraryWork(override.openLibraryKey);
        if (book) {
          let meta = metaFromOpenLibraryBook(book, {
            matchScore: 100,
            source: 'override',
            corrKey,
            chapter: ch.chapter ?? audiobookChapter,
            chapterLabel: ch.label,
          });
          meta = await enrichAudiobookCoverArt(meta, {
            title: book.title || override.title,
            artist: book.author,
            asin: override.audibleAsin,
            fallbackPosterUrl: stickyPoster,
          });
          // OL Correct picks must still offer Audible/ABS shelf linking by title.
          meta = await attachShelfCandidate(meta, q);
          metaCache.set(cacheKey, meta);
          return meta;
        }
      }
      // Override present but providers failed — still show sticky Correct cover/title.
      if (override.title || stickyPoster || override.audibleAsin || override.openLibraryKey) {
        let meta = withAudiobookChapter(
          {
            matched: true,
            confident: true,
            matchScore: 100,
            source: 'override',
            type: 'audiobook',
            audibleAsin: override.audibleAsin,
            openLibraryKey: override.openLibraryKey,
            title: override.title || 'Audiobook',
            posterUrl: stickyPoster,
            backdropUrl: stickyPoster,
            correction: corr,
          },
          ch.chapter ?? audiobookChapter,
          ch.label
        );
        meta = await enrichAudiobookCoverArt(meta, {
          title: override.title,
          asin: override.audibleAsin,
          fallbackPosterUrl: stickyPoster,
        });
        meta = await attachShelfCandidate(meta, q);
        metaCache.set(cacheKey, meta);
        return meta;
      }
    }

    if ((youtubeLike || videoIdHint) && hasYoutube) {
      const ytMeta = await resolveYoutubeForQuery(q, searchQ, corrKey, dismissed);
      if (ytMeta) {
        metaCache.set(cacheKey, ytMeta);
        return ytMeta;
      }
    }

    // YouTube sessions never fall through to TMDB/TVDB (unlike unknown cast).
    if (youtubeLike || videoIdHint) {
      const data: NowPlayingMeta = {
        matched: false,
        confident: false,
        correction: corr,
        error:
          youtubeLike && !usableTitle && !videoIdHint
            ? 'youtube_no_id'
            : !hasYoutube
              ? 'youtube_unconfigured'
              : 'youtube_unmatched',
      };
      metaCache.set(cacheKey, data);
      return data;
    }

    if (audiobookLike || audibleAsin) {
      const abMeta = await resolveAudiobookForQuery(q, corrKey, dismissed);
      if (abMeta) {
        const withShelf = await attachShelfCandidate(abMeta, q);
        metaCache.set(cacheKey, withShelf);
        return withShelf;
      }
    }

    // Don't let chapter numbers like "33" hit TMDB for Audible sessions.
    if (audiobookLike || audibleAsin) {
      const data: NowPlayingMeta = {
        matched: false,
        confident: false,
        correction: corr,
        error: 'audiobook_unmatched',
      };
      metaCache.set(cacheKey, data);
      return data;
    }

    // Jellyfin / HA music: never auto-match TMDB TV/movies from track or album titles.
    if (musicLike) {
      const matched = await matchMusicBrainzReleaseGroup({
        title: titleRaw,
        artist: q.artist,
        album: q.album || seriesRaw,
      });
      if (matched && !dismissed.has(`musicbrainz:${matched.hit.id}`)) {
        const meta = metaFromMusicRelease(matched.hit, {
          matchScore: matched.score,
          source: 'musicbrainz',
          corrKey,
          username,
        });
        metaCache.set(cacheKey, meta);
        return meta;
      }
      const data: NowPlayingMeta = {
        matched: false,
        confident: false,
        correction: corr,
        error: 'music_unmatched',
      };
      metaCache.set(cacheKey, data);
      return data;
    }

    if (!hasTmdb) {
      return { matched: false, error: 'tmdb_unconfigured', correction: corr };
    }

    if (override && (override.type === 'tv' || override.type === 'movie') && override.tmdbId) {
      let ovSeason = season;
      let ovEpisode = episode;
      // Show-only overrides (common on Pi after Identify) must still resolve S/E.
      if (
        override.type === 'tv' &&
        !(ovSeason && ovEpisode) &&
        episodeProbe &&
        normalizeTitle(episodeProbe) !== normalizeTitle(override.title || searchQ)
      ) {
        const epMatch = await resolveEpisodeProbe({
          episodeTitle: episodeProbe,
          tmdbShowId: override.tmdbId,
          seriesName: override.title || null,
          minSim: videoMinSim,
        });
        if (epMatch && epMatch.tmdbShowId === override.tmdbId) {
          ovSeason = epMatch.seasonNumber;
          ovEpisode = epMatch.episodeNumber;
          persistEpisodeOnOverride(epMatch);
        }
        // Keep Correct show sticky — never remap to a different series mid-session.
      }

      const detail = await fetchTmdbDetail(override.type, override.tmdbId);
      if (detail) {
        const meta = await buildMetaFromDetail({
          kind: override.type,
          detail,
          searchQ,
          season: ovSeason,
          episode: ovEpisode,
          matchScore: 100,
          source: 'override',
        });
        meta.correction = correctionStatus(corrKey, username);
        metaCache.set(cacheKey, meta);
        return meta;
      }
    }

    const knownVideoApp = knownVideoAppEarly;
    const minSim = videoMinSim;

    const unmatchedVideoFallback = async (): Promise<NowPlayingMeta> => {
      if (!knownVideoApp) {
        return { matched: false, confident: false, correction: corr };
      }
      return unmatchedKnownVideoMeta({
        corr,
        q,
        seeds: [episodeProbe, seriesRaw, searchQ].filter(Boolean),
      });
    };

    // Episode-title-first when cast strongly indicates TV, or when the cast only
    // sent an episode-like title (common on Paramount+/Hulu/Max with content_type=video).
    const tryEpisodeFirst =
      Boolean(episodeProbe) &&
      (typeHint === 'tv' || (typeHint === 'unknown' && !seriesRaw) || knownVideoApp) &&
      (!seriesRaw || normalizeTitle(episodeProbe) !== normalizeTitle(seriesRaw));

    if (tryEpisodeFirst) {
      const epMatch = await resolveEpisodeByTitle(episodeProbe, { minSim });
      if (epMatch) {
        persistEpisodeOnOverride(epMatch);
        const meta = await applyEpisodeMatch(epMatch);
        if (meta) return meta;
      }
      // Episode search (Wikidata + recent/Up Next show scan) when unique auto-match missed.
      if (knownVideoApp) {
        try {
          const seedShows = await collectVideoSeedShows(q);
          const searchHits = await searchNowPlayingTitles(episodeProbe, {
            appName: q.appName,
            contentType: q.contentType,
            mediaContentId: q.mediaContentId,
            title: titleRaw,
            seedShows: seedShows.length ? seedShows : undefined,
          });
          const tvdbEp = acceptUniqueEpisodeSearchHit(episodeProbe, searchHits, minSim);
          if (tvdbEp) {
            persistEpisodeOnOverride(tvdbEp);
            const meta = await applyEpisodeMatch(tvdbEp);
            if (meta) return meta;
          }
        } catch {
          /* best-effort */
        }
      }
    }

    // Ambiguous casts: search TV + movie + multi with no type bias.
    // Strong hints: still include multi, plus the dedicated type endpoint.
    // For video apps also probe seriesTitle || title as a show search.
    const showProbe =
      cleanSearchTitle(seriesRaw || usableTitle) || usableTitle || seriesRaw || searchQ;
    const [tvTyped, movieTyped, multi] = await Promise.all([
      typeHint === 'movie' ? Promise.resolve([] as TmdbSearchHit[]) : searchTmdb('/search/tv', searchQ),
      typeHint === 'tv' ? Promise.resolve([] as TmdbSearchHit[]) : searchTmdb('/search/movie', searchQ),
      searchTmdb('/search/multi', searchQ),
    ]);

    const typedHits: TmdbSearchHit[] = [
      ...tvTyped.map((h) => ({ ...h, media_type: 'tv' as const })),
      ...movieTyped.map((h) => ({ ...h, media_type: 'movie' as const })),
    ];
    const byKey = new Map<string, TmdbSearchHit>();
    for (const hit of [...typedHits, ...multi]) {
      const kind = hit.media_type;
      if (kind !== 'tv' && kind !== 'movie') continue;
      const key = `${kind}:${hit.id}`;
      if (dismissed.has(key)) continue;
      if (!byKey.has(key)) byKey.set(key, { ...hit, media_type: kind });
    }

    // Prefer max(episodeSim, showSim) for video apps when probing episode-only titles.
    let pick = pickBestHit(searchQ, [...byKey.values()], prefer, minSim);
    if (knownVideoApp && episodeProbe && showProbe && showProbe !== searchQ) {
      const showPick = pickBestHit(showProbe, [...byKey.values()], prefer, minSim);
      if (showPick && (!pick || showPick.similarity > pick.similarity)) {
        pick = showPick;
      }
    }

    if (!pick || (pick.hit.media_type !== 'tv' && pick.hit.media_type !== 'movie')) {
      // Last chance: unique episode-title guarantee (even when typeHint wasn't tv).
      if (episodeProbe && !tryEpisodeFirst) {
        const epMatch = await resolveEpisodeByTitle(episodeProbe, { minSim });
        if (epMatch) {
          persistEpisodeOnOverride(epMatch);
          const meta = await applyEpisodeMatch(epMatch);
          if (meta) return meta;
        }
      }
      const data = await unmatchedVideoFallback();
      metaCache.set(cacheKey, data);
      return data;
    }

    const kind = pick.hit.media_type as 'tv' | 'movie';
    let resolvedSeason = season;
    let resolvedEpisode = episode;

    // Show matched but cast omitted S/E — match episode title within this show.
    if (
      kind === 'tv' &&
      !(resolvedSeason && resolvedEpisode) &&
      episodeProbe &&
      normalizeTitle(episodeProbe) !== normalizeTitle(hitLabel(pick.hit) || searchQ)
    ) {
      const epMatch = await resolveEpisodeProbe({
        episodeTitle: episodeProbe,
        tmdbShowId: pick.hit.id,
        seriesName: hitLabel(pick.hit),
        minSim,
      });
      if (epMatch && epMatch.tmdbShowId === pick.hit.id) {
        resolvedSeason = epMatch.seasonNumber;
        resolvedEpisode = epMatch.episodeNumber;
        persistEpisodeOnOverride(epMatch);
      }
    }

    const detail = await fetchTmdbDetail(kind, pick.hit.id);
    if (!detail) {
      const data = await unmatchedVideoFallback();
      data.error = 'tmdb_detail_failed';
      metaCache.set(cacheKey, data);
      return data;
    }

    const meta = await buildMetaFromDetail({
      kind,
      detail,
      searchQ,
      season: resolvedSeason,
      episode: resolvedEpisode,
      matchScore: Math.round(pick.similarity),
      source: 'tmdb',
      fallbackPoster: pick.hit.poster_path,
      fallbackBackdrop: pick.hit.backdrop_path,
      fallbackOverview: pick.hit.overview,
    });
    meta.correction = correctionStatus(corrKey, username);
    metaCache.set(cacheKey, meta);
    return meta;
  } catch (err) {
    return {
      matched: false,
      error: err instanceof Error ? err.message : String(err),
      correction: corr,
    };
  }
}

export type TmdbLogoLookup = {
  logoUrl: string | null;
  tmdbId?: number;
  type?: 'tv' | 'movie';
};

type LogoCacheEntry = TmdbLogoLookup;
const logoCache = new TtlLruCache<LogoCacheEntry>({ maxEntries: META_CACHE_MAX, ttlMs: CACHE_MS });

/**
 * Lightweight TMDB logo fetch for Jellyfin (and similar) — title wordmark only.
 * Prefer `tmdbId`+`type` when known (movies); otherwise one search + images.
 */
export async function lookupTmdbLogo(opts: {
  title?: string | null;
  type?: 'tv' | 'movie' | null;
  tmdbId?: number | null;
}): Promise<TmdbLogoLookup> {
  if (!config.tmdb.apiKey && !config.tmdb.accessToken) {
    return { logoUrl: null };
  }

  const kind: 'tv' | 'movie' | null =
    opts.type === 'movie' ? 'movie' : opts.type === 'tv' ? 'tv' : null;
  const title = (opts.title || '').trim();
  const knownId = opts.tmdbId && opts.tmdbId > 0 ? opts.tmdbId : null;
  const searchQ = cleanSearchTitle(title) || title;

  const cacheKey =
    knownId && kind
      ? `${CACHE_VER}|logo|id|${kind}|${knownId}`
      : `${CACHE_VER}|logo|q|${kind || 'any'}|${searchQ.toLowerCase()}`;

  const cached = logoCache.get(cacheKey);
  if (cached) return cached;

  try {
    let id = knownId;
    let resolvedKind = kind;

    if (!id || !resolvedKind) {
      if (!searchQ) return { logoUrl: null };
      const preferLogo: 'tv' | 'movie' | null =
        resolvedKind === 'movie' ? 'movie' : resolvedKind === 'tv' ? 'tv' : null;
      const [tvResults, movieResults] = await Promise.all([
        preferLogo === 'movie' ? Promise.resolve([] as TmdbSearchHit[]) : searchTmdb('/search/tv', searchQ),
        preferLogo === 'tv' ? Promise.resolve([] as TmdbSearchHit[]) : searchTmdb('/search/movie', searchQ),
      ]);
      const typed = [
        ...tvResults.map((h) => ({ ...h, media_type: 'tv' as const })),
        ...movieResults.map((h) => ({ ...h, media_type: 'movie' as const })),
      ];
      const pick = pickBestHit(searchQ, typed, preferLogo);
      if (!pick) {
        const empty: TmdbLogoLookup = { logoUrl: null };
        logoCache.set(cacheKey, empty);
        return empty;
      }
      id = pick.hit.id;
      resolvedKind = pick.hit.media_type === 'movie' ? 'movie' : 'tv';
    }

    const imagesRes = await fetch(
      tmdbUrl(`/${resolvedKind}/${id}/images`, { include_image_language: 'en,null' }),
      { headers: tmdbHeaders(), signal: AbortSignal.timeout(8000) }
    );
    if (!imagesRes.ok) {
      const empty: TmdbLogoLookup = { logoUrl: null, tmdbId: id, type: resolvedKind };
      logoCache.set(cacheKey, empty);
      return empty;
    }
    const images = (await imagesRes.json()) as {
      logos?: Array<{ file_path?: string; iso_639_1?: string | null; vote_average?: number }>;
    };
    const data: TmdbLogoLookup = {
      logoUrl: pickLogoUrl(images.logos),
      tmdbId: id,
      type: resolvedKind,
    };
    logoCache.set(cacheKey, data);
    return data;
  } catch {
    return { logoUrl: null };
  }
}
