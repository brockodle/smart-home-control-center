/**
 * Confirm / auto-apply an Up Next launch expectation as the current cast identity.
 */
import { castCorrectionKey, setOverride } from './nowPlayingCorrections.js';
import {
  invalidateNowPlayingMetaCache,
  resolveNowPlayingMeta,
  type NowPlayingMeta,
} from './nowPlayingMeta.js';
import { syncUpNextFromNowPlayingMeta } from './upNextFromNowPlayingMeta.js';
import { nativeContentFingerprint } from './nativeEpisodePin.js';
import { getNativeAppPresenceGeneration } from './nativeAppPresence.js';
import {
  clearLaunchExpectation,
  expectationAppliesToEntity,
  isWithinLaunchAutoApplyWindow,
  loadLaunchExpectation,
  type UpNextLaunchExpectation,
} from './upNextLaunchExpectation.js';
import { recordAppRecent, recordWatch, setSeriesActor, normalizeAppKey } from './nowPlayingHistory.js';

export type ApplyLaunchExpectationInput = {
  expectation: UpNextLaunchExpectation;
  entityId?: string;
  appName?: string | null;
  title?: string | null;
  seriesTitle?: string | null;
  contentType?: string | null;
  season?: number | null;
  episode?: number | null;
  username?: string | null;
};

export type ApplyLaunchExpectationResult = {
  ok: true;
  key: string;
  meta: NowPlayingMeta;
  upNext: { synced: boolean; itemId?: string };
  expectation: UpNextLaunchExpectation;
};

export async function applyLaunchExpectationOverride(
  input: ApplyLaunchExpectationInput
): Promise<ApplyLaunchExpectationResult> {
  const { expectation } = input;
  const entityId = input.entityId || '';
  const appName = input.appName ?? null;
  if (entityId && !expectationAppliesToEntity(expectation, entityId, appName)) {
    throw Object.assign(new Error('device_mismatch'), { status: 409 });
  }

  const tmdbId = Number(expectation.tmdbId);
  const type: 'tv' | 'movie' = expectation.mediaType === 'movie' ? 'movie' : 'tv';
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
    throw Object.assign(new Error('expectation_missing_tmdb'), { status: 400 });
  }

  const season =
    type === 'tv' && expectation.seasonNumber && expectation.seasonNumber > 0
      ? Math.floor(expectation.seasonNumber)
      : input.season && input.season > 0
        ? Math.floor(input.season)
        : null;
  const episode =
    type === 'tv' && expectation.episodeNumber && expectation.episodeNumber > 0
      ? Math.floor(expectation.episodeNumber)
      : input.episode && input.episode > 0
        ? Math.floor(input.episode)
        : null;

  const presenceGeneration = entityId ? getNativeAppPresenceGeneration(entityId) : null;
  const q = {
    title: input.title || null,
    seriesTitle: input.seriesTitle || null,
    contentType: input.contentType || null,
    appName,
    presenceGeneration,
  };
  const key = castCorrectionKey(q);
  const fingerprint = nativeContentFingerprint({
    title: input.title || expectation.title,
    seriesTitle: input.seriesTitle || expectation.title,
    season,
    episode,
    presenceGeneration,
  });
  setOverride(key, {
    tmdbId,
    type,
    title: expectation.title,
    seasonNumber: season,
    episodeNumber: episode,
    contentFingerprint: fingerprint,
  });
  invalidateNowPlayingMetaCache();
  const meta = await resolveNowPlayingMeta({
    ...q,
    season,
    episode,
  });
  const upNext = syncUpNextFromNowPlayingMeta(meta);
  clearLaunchExpectation();
  const username = (input.username || '').trim();
  if (username) {
    try {
      recordAppRecent(username, appName, {
        tmdbId,
        type,
        title: expectation.title,
        seasonNumber: season || undefined,
        episodeNumber: episode || undefined,
        source: 'launch',
      });
      if (type === 'tv' && season && episode) {
        recordWatch(username, {
          tmdbId,
          type: 'tv',
          title: expectation.title,
          seasonNumber: season,
          episodeNumber: episode,
          appKey: normalizeAppKey(appName) || undefined,
          entityId: entityId || undefined,
          source: 'confirm',
        });
      } else if (type === 'tv') {
        setSeriesActor(tmdbId, username);
      }
    } catch {
      /* best-effort */
    }
  } else if (type === 'tv' && tmdbId > 0) {
    /* auto-apply has no user — Up Next still updated */
  }
  return { ok: true, key, meta, upNext, expectation };
}

/**
 * Auto-apply within the 5-minute window when cast is on a matching device/provider.
 * Cast title is optional — expectation already carries tmdbId / title / S/E from Up Next launch.
 */
export async function maybeAutoApplyLaunchExpectation(input: {
  entityId: string;
  appName?: string | null;
  title?: string | null;
  seriesTitle?: string | null;
  contentType?: string | null;
  /** playing | paused | on — skip idle/home */
  state?: string | null;
}): Promise<ApplyLaunchExpectationResult | null> {
  const expectation = loadLaunchExpectation();
  if (!expectation) return null;
  if (!isWithinLaunchAutoApplyWindow(expectation)) return null;

  const state = (input.state || '').toLowerCase();
  if (state && state !== 'playing' && state !== 'paused' && state !== 'on') return null;

  if (!expectationAppliesToEntity(expectation, input.entityId, input.appName)) return null;

  const tmdbId = Number(expectation.tmdbId);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;

  try {
    return await applyLaunchExpectationOverride({
      expectation,
      entityId: input.entityId,
      appName: input.appName,
      title: input.title || expectation.title,
      seriesTitle: input.seriesTitle,
      contentType: input.contentType,
    });
  } catch {
    return null;
  }
}
