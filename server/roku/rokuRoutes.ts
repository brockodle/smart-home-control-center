import { Router } from 'express';
import { isSafeToken } from './rokuDeviceRegistry.js';
import { isRokuError } from './rokuErrors.js';
import { getRokuLaunchCoordinator } from './rokuLaunchCoordinator.js';
import { ROKU_REMOTE_KEYS, type LaunchMediaInput, type RemoteAction } from './rokuTypes.js';

export const rokuRouter = Router();

function sendError(res: import('express').Response, err: unknown) {
  if (isRokuError(err)) {
    res.status(err.status).json({
      success: false,
      code: err.code,
      message: err.message,
      error: err.code,
    });
    return;
  }
  res.status(500).json({
    success: false,
    code: 'APP_LAUNCH_FAILED',
    message: err instanceof Error ? err.message : String(err),
    error: 'internal_error',
  });
}

rokuRouter.get('/devices', (_req, res) => {
  try {
    res.json(getRokuLaunchCoordinator().listDevices());
  } catch (err) {
    sendError(res, err);
  }
});

rokuRouter.get('/devices/:deviceId/status', async (req, res) => {
  try {
    const status = await getRokuLaunchCoordinator().deviceStatus(String(req.params.deviceId));
    res.json(status);
  } catch (err) {
    sendError(res, err);
  }
});

rokuRouter.get('/devices/:deviceId/apps', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1';
    const providers = await getRokuLaunchCoordinator().providers(
      String(req.params.deviceId),
      refresh
    );
    res.json(providers);
  } catch (err) {
    sendError(res, err);
  }
});

rokuRouter.get('/devices/:deviceId/providers', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1';
    const providers = await getRokuLaunchCoordinator().providers(
      String(req.params.deviceId),
      refresh
    );
    res.json(providers);
  } catch (err) {
    sendError(res, err);
  }
});

rokuRouter.post('/devices/:deviceId/launch', async (req, res) => {
  try {
    const body = req.body || {};
    const mediaType = String(body.mediaType || 'movie').trim() as LaunchMediaInput['mediaType'];
    if (!['movie', 'tv', 'episode'].includes(mediaType)) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: 'mediaType must be movie, tv, or episode',
      });
      return;
    }
    const media: LaunchMediaInput = {
      mediaId: String(body.mediaId || '').trim(),
      mediaType,
      provider: String(body.provider || '').trim(),
      title: body.title != null ? String(body.title) : undefined,
      tmdbId: body.tmdbId != null ? Number(body.tmdbId) : null,
      jellyfinId: body.jellyfinId != null ? String(body.jellyfinId) : null,
      seasonNumber: body.seasonNumber != null ? Number(body.seasonNumber) : undefined,
      episodeNumber: body.episodeNumber != null ? Number(body.episodeNumber) : undefined,
      providerLink: body.providerLink,
    };
    if (!media.mediaId || !media.provider) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: 'mediaId and provider are required',
      });
      return;
    }
    const result = await getRokuLaunchCoordinator().launch(String(req.params.deviceId), media);
    res.status(result.success ? 200 : 502).json(result);
  } catch (err) {
    sendError(res, err);
  }
});

rokuRouter.post('/devices/:deviceId/remote', async (req, res) => {
  try {
    const action = String(req.body?.action || '').trim() as RemoteAction;
    if (!action || !(action in ROKU_REMOTE_KEYS)) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: `action must be one of: ${Object.keys(ROKU_REMOTE_KEYS).join(', ')}`,
      });
      return;
    }
    if (!isSafeToken(String(req.params.deviceId))) {
      res.status(400).json({ success: false, code: 'INVALID_REQUEST', message: 'Invalid device id' });
      return;
    }
    const result = await getRokuLaunchCoordinator().remote(String(req.params.deviceId), action);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});
