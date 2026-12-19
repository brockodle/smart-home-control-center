/**
 * Confirm a binge / near-end next-episode prompt as the current NP identity.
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
  clearBingeAssumption,
  type BingeAssumption,
} from './bingeAssumption.js';

export type ApplyBingeAssumptionResult = {
  ok: true;
  assumption: BingeAssumption;
  meta: NowPlayingMeta;
  upNext: { synced: boolean; itemId?: string };
};

export async function applyBingeAssumptionOverride(input: {
  assumption: BingeAssumption;
  username?: string | null;
}): Promise<ApplyBingeAssumptionResult> {
  const { assumption } = input;
  const tmdbId = Number(assumption.tmdbId);
  const presenceGeneration =
    getNativeAppPresenceGeneration(assumption.entityId) ??
    assumption.presenceGeneration ??
    null;
  const q = {
    title: assumption.castTitle || null,
    seriesTitle: assumption.castSeriesTitle || assumption.seriesTitle || null,
    contentType: assumption.castContentType || null,
    appName: assumption.appName || null,
    entityId: assumption.entityId,
    presenceGeneration,
    season: assumption.seasonNumber,
    episode: assumption.episodeNumber,
  };

  if (Number.isFinite(tmdbId) && tmdbId > 0) {
    const key = castCorrectionKey(q);
    const fingerprint = nativeContentFingerprint({
      title: assumption.castTitle || assumption.seriesTitle,
      seriesTitle: assumption.castSeriesTitle || assumption.seriesTitle,
      season: assumption.seasonNumber,
      episode: assumption.episodeNumber,
      presenceGeneration,
    });
    setOverride(
      key,
      {
        tmdbId,
        type: 'tv',
        title: assumption.seriesTitle,
        seasonNumber: assumption.seasonNumber,
        episodeNumber: assumption.episodeNumber,
        contentFingerprint: fingerprint,
      },
      input.username || null
    );
    invalidateNowPlayingMetaCache();
  }

  if (assumption.upNextItemId) {
    try {
      const { setUpNextProgress } = await import('../routes/upNext.js');
      setUpNextProgress(assumption.upNextItemId, {
        seasonNumber: assumption.seasonNumber,
        episodeNumber: assumption.episodeNumber,
      });
    } catch {
      /* ignore */
    }
  }

  const meta = await resolveNowPlayingMeta({ ...q, username: input.username || null });
  const upNext = syncUpNextFromNowPlayingMeta(meta);
  clearBingeAssumption();
  return { ok: true, assumption, meta, upNext };
}
