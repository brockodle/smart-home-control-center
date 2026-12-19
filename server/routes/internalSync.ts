import { Router } from 'express';
import { config } from '../config.js';
import {
  applyPeerEnvelope,
  buildEnvelope,
  type SyncEnvelope,
  type SyncKind,
} from '../lib/dataSync.js';
import {
  clearExternalNowPlaying,
  getExternalNowPlaying,
  setExternalNowPlaying,
} from '../lib/externalNowPlaying.js';
import {
  ingestWifiDebugMdns,
  WifiDebugMdnsIngestError,
  type WifiDebugMdnsIngestBody,
} from '../android-tv/androidTvMdnsIngest.js';

export const internalSyncRouter = Router();

function bearerToken(req: import('express').Request): string {
  const header = req.get('authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function requireSyncSecret(req: import('express').Request, res: import('express').Response): boolean {
  const secret = config.dataSync.secret;
  if (!secret) {
    res.status(503).json({ error: 'data_sync_not_configured' });
    return false;
  }
  const token = bearerToken(req);
  if (!token || token !== secret) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return true;
}

function requireNpNotifySecret(
  req: import('express').Request,
  res: import('express').Response
): boolean {
  const secret = config.npNotify.secret;
  if (!secret) {
    res.status(503).json({ error: 'np_notify_not_configured' });
    return false;
  }
  const token = bearerToken(req);
  if (!token || token !== secret) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return true;
}

internalSyncRouter.post('/sync', (req, res) => {
  if (!requireSyncSecret(req, res)) return;
  const body = req.body as SyncEnvelope;
  const result = applyPeerEnvelope(body);
  res.json(result);
});

internalSyncRouter.get('/sync/:kind', (req, res) => {
  if (!requireSyncSecret(req, res)) return;
  const kind = String(req.params.kind || '') as SyncKind;
  if (
    kind !== 'up-next' &&
    kind !== 'gamebase' &&
    kind !== 'corrections' &&
    kind !== 'np-history' &&
    kind !== 'my-list' &&
    kind !== 'hub-wallpaper'
  ) {
    res.status(400).json({ error: 'invalid_kind' });
    return;
  }
  res.json(buildEnvelope(kind));
});

/**
 * Home Cinema (NAS) → Control Center Now Playing push.
 * POST body: { playing, paused?, title?, subtitle?, posterUrl?, positionSec?, ... }
 * Clear with { playing: false } or DELETE.
 */
internalSyncRouter.post('/now-playing', (req, res) => {
  if (!requireNpNotifySecret(req, res)) return;
  const body = (req.body || {}) as Record<string, unknown>;
  const contentType =
    body.contentType === 'movie' ||
    body.contentType === 'tv' ||
    body.contentType === 'video' ||
    body.contentType === 'music' ||
    body.contentType === 'game'
      ? body.contentType
      : null;
  const snap = setExternalNowPlaying({
    source: 'home_cinema',
    playing: Boolean(body.playing),
    active: typeof body.active === 'boolean' ? body.active : Boolean(body.playing),
    paused: Boolean(body.paused),
    title: typeof body.title === 'string' ? body.title : null,
    subtitle: typeof body.subtitle === 'string' ? body.subtitle : null,
    posterUrl: typeof body.posterUrl === 'string' ? body.posterUrl : null,
    positionSec: typeof body.positionSec === 'number' ? body.positionSec : null,
    durationSec: typeof body.durationSec === 'number' ? body.durationSec : null,
    positionMeasuredAt:
      typeof body.positionMeasuredAt === 'string'
        ? body.positionMeasuredAt
        : typeof body.updatedAt === 'string'
          ? body.updatedAt
          : null,
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
    path: typeof body.path === 'string' ? body.path : null,
    root: typeof body.root === 'number' ? body.root : null,
    deviceName: typeof body.deviceName === 'string' ? body.deviceName : 'Home Cinema',
    contentType,
    jellyfinItemId: typeof body.jellyfinItemId === 'string' ? body.jellyfinItemId : null,
    seriesTitle: typeof body.seriesTitle === 'string' ? body.seriesTitle : null,
    episodeTitle: typeof body.episodeTitle === 'string' ? body.episodeTitle : null,
    seasonNumber: typeof body.seasonNumber === 'number' ? body.seasonNumber : null,
    episodeNumber: typeof body.episodeNumber === 'number' ? body.episodeNumber : null,
    overview: typeof body.overview === 'string' ? body.overview : null,
    episodeOverview: typeof body.episodeOverview === 'string' ? body.episodeOverview : null,
    year: typeof body.year === 'number' ? body.year : null,
    tmdbId: typeof body.tmdbId === 'number' ? body.tmdbId : null,
    tvdbId: typeof body.tvdbId === 'string' ? body.tvdbId : null,
    imdbId: typeof body.imdbId === 'string' ? body.imdbId : null,
    backdropUrl: typeof body.backdropUrl === 'string' ? body.backdropUrl : null,
    logoUrl: typeof body.logoUrl === 'string' ? body.logoUrl : null,
    episodeStillUrl: typeof body.episodeStillUrl === 'string' ? body.episodeStillUrl : null,
    genres: Array.isArray(body.genres) ? (body.genres as unknown[]).map(String) : null,
    rating: typeof body.rating === 'number' ? body.rating : null,
    tagline: typeof body.tagline === 'string' ? body.tagline : null,
  });
  res.json({ ok: true, snapshot: snap });
});

internalSyncRouter.get('/now-playing', (req, res) => {
  if (!requireNpNotifySecret(req, res)) return;
  res.json({ snapshot: getExternalNowPlaying() });
});

internalSyncRouter.delete('/now-playing', (req, res) => {
  if (!requireNpNotifySecret(req, res)) return;
  clearExternalNowPlaying();
  res.json({ ok: true });
});

/**
 * nas-host (or any LAN host) mDNS watcher → Pi wifi-debug overlay.
 * Bearer DATA_SYNC_SECRET. Never accepts pairing codes.
 */
internalSyncRouter.post('/android-tv/wifi-debug-mdns', (req, res) => {
  if (!requireSyncSecret(req, res)) return;
  try {
    const body = (req.body || {}) as WifiDebugMdnsIngestBody;
    const result = ingestWifiDebugMdns(body);
    res.json(result);
  } catch (err) {
    if (err instanceof WifiDebugMdnsIngestError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }
    res.status(500).json({
      error: 'ingest_failed',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});
