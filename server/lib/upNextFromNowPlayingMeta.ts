import {
  listUpNextItems,
  setUpNextProgress,
} from '../routes/upNext.js';
import type { NowPlayingMeta } from './nowPlayingMeta.js';
import {
  matchUpNextItemFromNowPlaying,
  shouldApplyNowPlayingProgress,
} from './upNextNowPlayingMatch.js';

/** Apply a trusted Now Playing TV episode to Up Next immediately (manual identify). */
export function syncUpNextFromNowPlayingMeta(meta: NowPlayingMeta): {
  synced: boolean;
  itemId?: string;
} {
  if (!meta.matched || meta.confident === false) return { synced: false };
  if (meta.type !== 'tv') return { synced: false };
  const season = meta.seasonNumber && meta.seasonNumber > 0 ? meta.seasonNumber : null;
  const episode = meta.episodeNumber && meta.episodeNumber > 0 ? meta.episodeNumber : null;
  if (!season || !episode) return { synced: false };

  const items = listUpNextItems();
  const hit = matchUpNextItemFromNowPlaying(items, {
    seriesTitle: meta.title || null,
    title: meta.title || null,
    tmdbId: meta.tmdbId ?? null,
    type: 'tv',
    seasonNumber: season,
    episodeNumber: episode,
    confident: true,
  });
  if (!hit) return { synced: false };
  if (!shouldApplyNowPlayingProgress(hit.progress, season, episode)) {
    return { synced: false, itemId: hit.id };
  }
  const saved = setUpNextProgress(hit.id, { seasonNumber: season, episodeNumber: episode });
  if (!saved) return { synced: false, itemId: hit.id };
  console.log(
    `[up-next-np-sync] manual identify synced "${hit.title}" → S${season}E${episode}`
  );
  return { synced: true, itemId: hit.id };
}
