import type { LaunchMediaInput, MediaProviderLink, ResolvedProviderLaunch } from './androidTvTypes.js';
import { getProvider, hostAllowedForProvider } from './androidTvProviderRegistry.js';
import { AndroidTvError } from './androidTvErrors.js';
import {
  normalizeNetflixUrl,
  resolveJustWatchDeepLink,
  unwrapOfferUrl,
} from './justWatchOffers.js';
import { config } from '../config.js';

function sanitizeOptionalUrl(raw: string | undefined, providerKey: string): string | undefined {
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new AndroidTvError('INVALID_MEDIA_URL', 'Invalid media URL', 400);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AndroidTvError('INVALID_MEDIA_URL', 'URL scheme not allowed', 400);
  }
  const def = getProvider(providerKey);
  if (!hostAllowedForProvider(def, url.hostname)) {
    throw new AndroidTvError(
      'INVALID_MEDIA_URL',
      `URL host “${url.hostname}” is not allowed for ${def.displayName}`,
      400
    );
  }
  return url.toString();
}

/** Soft sanitize for JW-derived URLs — reject without throwing so launch can fall back. */
function trySanitize(raw: string | undefined, providerKey: string): string | undefined {
  if (!raw) return undefined;
  try {
    return sanitizeOptionalUrl(raw, providerKey);
  } catch {
    return undefined;
  }
}

/**
 * Resolve a launch target. Builds allowlisted provider deep links from JustWatch
 * offers (TMDB id + region). Discovery/JustWatch click hosts are never used as VIEW targets.
 */
export async function resolveProviderLaunch(input: {
  media: LaunchMediaInput;
  providerLink?: MediaProviderLink;
  fetchImpl?: typeof fetch;
}): Promise<ResolvedProviderLaunch> {
  const def = getProvider(input.media.provider);
  const link = input.providerLink || input.media.providerLink;
  const fetchImpl = input.fetchImpl;

  let launchUrl: string | undefined;

  if (link?.launchUrl) {
    launchUrl = trySanitize(link.launchUrl, def.key);
  }

  if (!launchUrl && link?.externalContentId && def.key === 'netflix') {
    const id = link.externalContentId.replace(/\D/g, '');
    if (id) {
      launchUrl = trySanitize(`https://www.netflix.com/title/${id}`, def.key);
    }
  }

  if (!launchUrl && input.media.tmdbId) {
    const raw = await resolveJustWatchDeepLink({
      tmdbId: input.media.tmdbId,
      mediaType: input.media.mediaType,
      provider: def.key,
      title: input.media.title,
      seasonNumber: input.media.seasonNumber,
      episodeNumber: input.media.episodeNumber,
      region: config.tmdb.watchRegion,
      fetchImpl,
    });
    if (raw) {
      let candidate = raw;
      if (/justwatch\.com/i.test(candidate)) {
        candidate = (await unwrapOfferUrl(candidate, fetchImpl)) || '';
      }
      if (def.key === 'netflix' && candidate) {
        candidate = normalizeNetflixUrl(candidate);
      }
      launchUrl = trySanitize(candidate, def.key);
    }
  }

  return {
    provider: def.key,
    packageName: def.packageName,
    displayName: def.displayName,
    launchUrl,
    canOpenTitle: Boolean(launchUrl),
    canOpenApp: true,
  };
}
