import { getNativeAppPresenceGeneration, noteNativeAppPresence } from './nativeAppPresence.js';
import { haAttrNum, haAttrText } from './haMediaPlayers.js';
import { resolveNowPlayingMeta } from './nowPlayingMeta.js';
import type { NowPlayingMeta, NowPlayingMetaQuery } from './nowPlayingMetaTypes.js';

export type HaNowPlayingEntity = {
  entity_id: string;
  state?: string;
  attributes?: Record<string, unknown>;
};

/** Map HA media_player state to the full Now Playing meta query shape. */
export function buildNowPlayingMetaQueryFromHa(np: HaNowPlayingEntity): NowPlayingMetaQuery {
  const a = np.attributes || {};
  const appName = haAttrText(a.app_name) || haAttrText(a.app_id) || haAttrText(a.source) || null;
  const noted = noteNativeAppPresence({
    entityId: np.entity_id,
    appName,
    present: true,
  });
  const presenceGeneration =
    noted.generation > 0
      ? noted.generation
      : getNativeAppPresenceGeneration(np.entity_id) || null;

  return {
    title: haAttrText(a.media_title) || null,
    seriesTitle: haAttrText(a.media_series_title) || null,
    season: haAttrNum(a.media_season, { floor: true }),
    episode: haAttrNum(a.media_episode, { floor: true }),
    contentType: haAttrText(a.media_content_type) || null,
    appName,
    mediaContentId: haAttrText(a.media_content_id) || null,
    artist: haAttrText(a.media_artist) || haAttrText(a.media_album_artist) || null,
    album: haAttrText(a.media_album_name) || null,
    durationSec: haAttrNum(a.media_duration, { floor: true }),
    positionSec: haAttrNum(a.media_position, { allowZero: true, floor: true }),
    entityId: np.entity_id,
    presenceGeneration,
  };
}

/** Pick the best artwork URL from HA attrs and resolved meta. */
export function pickArtUrlFromHa(
  np: HaNowPlayingEntity,
  meta?: Pick<
    NowPlayingMeta,
    'posterUrl' | 'backdropUrl' | 'logoUrl' | 'episodeStillUrl'
  > | null
): string | null {
  const a = np.attributes || {};
  const fromHa =
    haAttrText(a.hc_episode_still_url) ||
    haAttrText(a.hc_poster_url) ||
    haAttrText(a.hc_backdrop_url) ||
    haAttrText(a.entity_picture) ||
    haAttrText(a.media_image_url);
  if (fromHa) return fromHa;

  if (!meta) return null;
  return (
    meta.episodeStillUrl ||
    meta.posterUrl ||
    meta.backdropUrl ||
    meta.logoUrl ||
    null
  );
}

/** Resolve poster/still art for ambient lighting and other server-side NP consumers. */
export async function resolveArtUrlForNowPlaying(np: HaNowPlayingEntity): Promise<string | null> {
  const query = buildNowPlayingMetaQueryFromHa(np);
  const direct = pickArtUrlFromHa(np, null);
  if (direct) return direct;

  if (!query.title && !query.seriesTitle) return null;

  try {
    const meta = await resolveNowPlayingMeta(query);
    return pickArtUrlFromHa(np, meta);
  } catch {
    return null;
  }
}
