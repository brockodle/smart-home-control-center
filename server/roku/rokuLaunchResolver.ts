import { config } from '../config.js';
import {
  normalizeNetflixUrl,
  resolveJustWatchDeepLink,
} from '../android-tv/justWatchOffers.js';
import type { LaunchMediaInput } from './rokuTypes.js';
import { getRokuProvider, resolveChannelId } from './rokuProviderRegistry.js';
import type { RokuApp, RokuProviderKey } from './rokuTypes.js';

export type ResolvedRokuLaunch = {
  provider: RokuProviderKey;
  displayName: string;
  channelId: string;
  /** Query params for /launch/<id>?… */
  params: Record<string, string>;
  canOpenTitle: boolean;
  canOpenApp: boolean;
};

function mediaTypeForRoku(media: LaunchMediaInput): string {
  if (media.mediaType === 'movie') return 'movie';
  if (media.mediaType === 'episode') return 'episode';
  return 'series';
}

function netflixContentId(media: LaunchMediaInput): string | null {
  const fromLink = media.providerLink?.externalContentId?.replace(/\D/g, '');
  if (fromLink) return fromLink;
  const url = media.providerLink?.launchUrl;
  if (url) {
    try {
      const n = normalizeNetflixUrl(url);
      const m = n.match(/\/(?:title|watch)\/(\d+)/);
      if (m?.[1]) return m[1];
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Resolve Roku channel + optional deep-link params from hub LaunchMediaInput.
 */
export async function resolveRokuLaunch(input: {
  media: LaunchMediaInput;
  installedApps?: RokuApp[] | null;
  fetchImpl?: typeof fetch;
}): Promise<ResolvedRokuLaunch> {
  const def = getRokuProvider(input.media.provider);
  const channelId = resolveChannelId(def, input.installedApps);
  const params: Record<string, string> = {};
  let canOpenTitle = false;

  if (def.key === 'jellyfin' && input.media.jellyfinId) {
    params.contentID = input.media.jellyfinId;
    params.MediaType = mediaTypeForRoku(input.media);
    canOpenTitle = true;
  } else if (def.key === 'netflix') {
    let contentId = netflixContentId(input.media);
    if (!contentId && input.media.tmdbId) {
      const raw = await resolveJustWatchDeepLink({
        tmdbId: input.media.tmdbId,
        mediaType: input.media.mediaType,
        provider: 'netflix',
        title: input.media.title,
        seasonNumber: input.media.seasonNumber,
        episodeNumber: input.media.episodeNumber,
        region: config.tmdb.watchRegion,
        fetchImpl: input.fetchImpl,
      });
      if (raw) {
        try {
          const n = normalizeNetflixUrl(raw);
          contentId = n.match(/\/(?:title|watch)\/(\d+)/)?.[1] || null;
        } catch {
          contentId = null;
        }
      }
    }
    if (contentId) {
      params.contentID = contentId;
      params.mediaType = mediaTypeForRoku(input.media);
      canOpenTitle = true;
    }
  } else if (def.canDeepLink && input.media.providerLink?.externalContentId) {
    params.contentID = input.media.providerLink.externalContentId;
    params.mediaType = mediaTypeForRoku(input.media);
    canOpenTitle = true;
  } else if (def.canDeepLink && input.media.tmdbId && def.key !== 'jellyfin') {
    const raw = await resolveJustWatchDeepLink({
      tmdbId: input.media.tmdbId,
      mediaType: input.media.mediaType,
      provider: def.key,
      title: input.media.title,
      seasonNumber: input.media.seasonNumber,
      episodeNumber: input.media.episodeNumber,
      region: config.tmdb.watchRegion,
      fetchImpl: input.fetchImpl,
    });
    // Many JW URLs are not Roku contentIDs — only use externalContentId-style numeric/guid.
    if (raw) {
      try {
        const u = new URL(raw);
        const last = u.pathname.split('/').filter(Boolean).pop() || '';
        if (/^[a-zA-Z0-9_-]{4,}$/.test(last) && !last.includes('.')) {
          params.contentID = last;
          params.mediaType = mediaTypeForRoku(input.media);
          canOpenTitle = true;
        }
      } catch {
        /* ignore */
      }
    }
  }

  return {
    provider: def.key,
    displayName: def.displayName,
    channelId,
    params,
    canOpenTitle,
    canOpenApp: true,
  };
}
