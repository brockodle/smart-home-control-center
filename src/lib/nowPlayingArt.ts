import {
  mediaArtCacheKey,
  recalledNpArtUrl,
  rememberNpArtUrl,
  trustedMeta,
} from './nowPlayingDisplay';
import type { HaMediaEntity, NowPlayingMeta } from './nowPlayingTypes';
import { optimizedMediaUrl } from './mediaUrl';

function withCacheBust(url: string, bust: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(bust)}`;
}

/**
 * NP art frame by media kind — drives aspect + object-fit so posters/stills/covers
 * aren't force-cropped into one shape.
 * - poster: movies + TV series art (≈2:3)
 * - widescreen: TV episode stills (≈16:9)
 * - square: audiobooks / music
 */
export type NowPlayingArtFrame = 'poster' | 'widescreen' | 'square';

export function nowPlayingArtFrame(
  meta: NowPlayingMeta | null | undefined,
  opts?: { isMusic?: boolean }
): NowPlayingArtFrame {
  const enrich = trustedMeta(meta) || meta;
  if (opts?.isMusic || enrich?.type === 'audiobook' || enrich?.type === 'music') {
    return 'square';
  }
  if (enrich?.type === 'movie') return 'poster';
  if (enrich?.type === 'tv') {
    return enrich.episodeStillUrl ? 'widescreen' : 'poster';
  }
  return 'square';
}

/** e.g. `now-playing-page--art-poster` */
export function nowPlayingArtFrameClass(
  prefix: 'now-playing-page' | 'now-playing-sheet' | 'now-playing-mini',
  meta: NowPlayingMeta | null | undefined,
  opts?: { isMusic?: boolean }
): string {
  return `${prefix}--art-${nowPlayingArtFrame(meta, opts)}`;
}

/** Soft unmatched suggestion art (known app, matched:false) — never leave NP empty. */
function softSuggestionArt(meta: NowPlayingMeta | null | undefined): NowPlayingMeta | null {
  if (!meta || meta.matched) return null;
  if (meta.posterUrl || meta.backdropUrl || meta.episodeStillUrl) return meta;
  const soft = meta.suggestions?.find((s) => s.posterUrl);
  if (!soft?.posterUrl) return null;
  return {
    ...meta,
    posterUrl: soft.posterUrl,
    title: meta.title || soft.title,
  };
}

export function nowPlayingArtUrl(
  entity: HaMediaEntity,
  meta: NowPlayingMeta | null,
  entityPicture: (id: string, cacheKey?: string | null) => string
): string | null {
  const enrich = trustedMeta(meta) || softSuggestionArt(meta);
  const bust = mediaArtCacheKey(entity);
  const isEpisode =
    enrich?.type === 'tv' &&
    (Boolean(enrich.episodeStillUrl) ||
      (enrich.seasonNumber != null && enrich.episodeNumber != null));

  const finish = (url: string | null): string | null => {
    if (url) {
      rememberNpArtUrl(entity, url);
      return url;
    }
    return recalledNpArtUrl(entity);
  };

  if (isEpisode && enrich?.episodeStillUrl) {
    return finish(withCacheBust(enrich.episodeStillUrl, bust));
  }

  if (enrich?.source === 'jellyfin') {
    if (enrich.episodeStillUrl) return finish(withCacheBust(enrich.episodeStillUrl, bust));
    if (enrich.backdropUrl) return finish(withCacheBust(enrich.backdropUrl, bust));
    if (enrich.posterUrl) return finish(withCacheBust(enrich.posterUrl, bust));
  }
  if (
    enrich &&
    (enrich.type === 'youtube' ||
      enrich.type === 'audiobook' ||
      enrich.type === 'music' ||
      enrich.type === 'game' ||
      enrich.source === 'youtube' ||
      enrich.source === 'audiobook' ||
      enrich.source === 'musicbrainz' ||
      enrich.source === 'home_cinema' ||
      enrich.source === 'override')
  ) {
    // Home Cinema posters are absolute public-app URLs; prefer same-origin HA picture
    // proxy so the browser never hits the tunnel without a JWT.
    if (enrich.source === 'home_cinema' && entity.attributes?.entity_picture) {
      return finish(entityPicture(entity.entity_id, bust));
    }
    const poster = enrich.posterUrl
      ? optimizedMediaUrl(enrich.posterUrl, 480) || enrich.posterUrl
      : null;
    const backdrop = enrich.backdropUrl
      ? optimizedMediaUrl(enrich.backdropUrl, 720) || enrich.backdropUrl
      : null;
    if (enrich.episodeStillUrl) return finish(withCacheBust(enrich.episodeStillUrl, bust));
    if (poster) return finish(poster);
    if (backdrop) return finish(backdrop);
    if (entity.attributes?.entity_picture) return finish(entityPicture(entity.entity_id, bust));
  }
  // Prefer enriched TMDB/TVDB posters over HA cast thumbnails — entity_picture often 404s.
  if (enrich?.episodeStillUrl && enrich.confident !== false) {
    return finish(withCacheBust(enrich.episodeStillUrl, bust));
  }
  if (enrich?.posterUrl) return finish(withCacheBust(enrich.posterUrl, bust));
  if (enrich?.backdropUrl) return finish(withCacheBust(enrich.backdropUrl, bust));
  if (entity.attributes?.entity_picture) return finish(entityPicture(entity.entity_id, bust));
  if (enrich?.episodeStillUrl) return finish(withCacheBust(enrich.episodeStillUrl, bust));
  return finish(null);
}

export function nowPlayingBackdropUrl(
  entity: HaMediaEntity,
  meta: NowPlayingMeta | null,
  entityPicture: (id: string, cacheKey?: string | null) => string
): string | null {
  const enrich = trustedMeta(meta) || softSuggestionArt(meta);
  const bust = mediaArtCacheKey(entity);
  if (enrich?.source === 'jellyfin') {
    if (enrich.backdropUrl) return withCacheBust(enrich.backdropUrl, bust);
    if (enrich.posterUrl) return withCacheBust(enrich.posterUrl, bust);
  }
  if (
    enrich &&
    (enrich.type === 'youtube' ||
      enrich.type === 'audiobook' ||
      enrich.type === 'music' ||
      enrich.type === 'game' ||
      enrich.source === 'youtube' ||
      enrich.source === 'audiobook' ||
      enrich.source === 'musicbrainz' ||
      enrich.source === 'home_cinema' ||
      enrich.source === 'override')
  ) {
    if (enrich.source === 'home_cinema' && entity.attributes?.entity_picture) {
      return entityPicture(entity.entity_id, bust);
    }
    const backdrop = enrich.backdropUrl
      ? optimizedMediaUrl(enrich.backdropUrl, 720) || enrich.backdropUrl
      : null;
    const poster = enrich.posterUrl
      ? optimizedMediaUrl(enrich.posterUrl, 480) || enrich.posterUrl
      : null;
    if (backdrop) return backdrop;
    if (poster) return poster;
    if (entity.attributes?.entity_picture) return entityPicture(entity.entity_id, bust);
  }
  if (enrich?.backdropUrl) return withCacheBust(enrich.backdropUrl, bust);
  if (enrich?.posterUrl) return withCacheBust(enrich.posterUrl, bust);
  if (entity.attributes?.entity_picture) return entityPicture(entity.entity_id, bust);
  if (enrich?.episodeStillUrl) return withCacheBust(enrich.episodeStillUrl, bust);
  return null;
}
