import { Router } from 'express';
import { isAndroidTvError } from './androidTvErrors.js';
import { getLaunchCoordinator } from './androidTvLaunchCoordinator.js';
import { createAndroidTvAdbService } from './androidTvAdbService.js';
import { createProcessRunner } from './processRunner.js';
import { getDeviceById, isSafeToken } from './androidTvDeviceRegistry.js';
import { assertLanWifiDebug } from './androidTvWifiDebugAccess.js';
import {
  clearWifiDebugPairingCode,
  getWifiDebugOverlay,
  isValidPairingCode,
  toWifiDebugPublic,
  upsertWifiDebug,
} from './androidTvWifiDebugStore.js';
import { REMOTE_KEYCODES, type LaunchMediaInput, type RemoteAction } from './androidTvTypes.js';

export const androidTvRouter = Router();

function sendError(res: import('express').Response, err: unknown) {
  if (isAndroidTvError(err)) {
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
    code: 'INTENT_LAUNCH_FAILED',
    message: err instanceof Error ? err.message : String(err),
    error: 'internal_error',
  });
}

/** Wi-Fi debug edit/pair: Pi ADB instance + LAN browser only. */
function requireLanWifiDebug(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction
) {
  const gate = assertLanWifiDebug(req);
  if (!gate.ok) {
    res.status(gate.status).json({ error: gate.error, message: gate.message });
    return;
  }
  next();
}

export { wifiDebugEditableForRequest } from './androidTvWifiDebugAccess.js';

androidTvRouter.get('/devices', (_req, res) => {
  try {
    res.json(getLaunchCoordinator().listDevices());
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.get('/devices/:deviceId/wifi-debug', requireLanWifiDebug, (req, res) => {
  try {
    const deviceId = String(req.params.deviceId);
    if (!isSafeToken(deviceId)) {
      res.status(400).json({ error: 'invalid_request', message: 'Invalid device id' });
      return;
    }
    const device = getDeviceById(deviceId);
    res.json({
      deviceId: device.id,
      name: device.name,
      wifiDebug: toWifiDebugPublic(device.id, { host: device.host, port: device.port }),
      editable: true,
    });
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.put('/devices/:deviceId/wifi-debug', requireLanWifiDebug, (req, res) => {
  try {
    const deviceId = String(req.params.deviceId);
    if (!isSafeToken(deviceId)) {
      res.status(400).json({ error: 'invalid_request', message: 'Invalid device id' });
      return;
    }
    const device = getDeviceById(deviceId);
    const body = req.body || {};
    const patch: {
      host?: string;
      port?: number;
      pairingHost?: string;
      pairingPort?: number | null;
      pairingCode?: string | null;
    } = {};
    if (body.host !== undefined) patch.host = String(body.host);
    if (body.port !== undefined) patch.port = Number(body.port);
    if (body.pairingHost !== undefined) patch.pairingHost = String(body.pairingHost);
    if (body.pairingPort !== undefined) {
      patch.pairingPort =
        body.pairingPort == null || body.pairingPort === ''
          ? null
          : Number(body.pairingPort);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'pairingCode')) {
      const raw = body.pairingCode;
      patch.pairingCode =
        raw == null || String(raw).trim() === '' ? '' : String(raw).trim();
    }
    try {
      upsertWifiDebug(deviceId, patch);
    } catch (err) {
      res.status(400).json({
        error: 'invalid_request',
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const merged = getDeviceById(deviceId);
    res.json({
      ok: true,
      deviceId: device.id,
      name: device.name,
      wifiDebug: toWifiDebugPublic(deviceId, { host: merged.host, port: merged.port }),
    });
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.post('/devices/:deviceId/wifi-debug/pair', requireLanWifiDebug, async (req, res) => {
  try {
    const deviceId = String(req.params.deviceId);
    if (!isSafeToken(deviceId)) {
      res.status(400).json({ error: 'invalid_request', message: 'Invalid device id' });
      return;
    }
    getDeviceById(deviceId);
    const overlay = getWifiDebugOverlay(deviceId);
    const body = req.body || {};
    const pairingHost = String(
      body.pairingHost || overlay?.pairingHost || overlay?.host || ''
    ).trim();
    // Blank / 0 / NaN must fall back to overlay — UI used to send Number('') === 0.
    let pairingPort: number | null = null;
    if (body.pairingPort !== undefined && body.pairingPort !== null && body.pairingPort !== '') {
      const n = Number(body.pairingPort);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) pairingPort = n;
    }
    if (pairingPort == null && overlay?.pairingPort != null) {
      const n = Number(overlay.pairingPort);
      if (Number.isInteger(n) && n >= 1 && n <= 65535) pairingPort = n;
    }
    const pairingCode = String(body.pairingCode || overlay?.pairingCode || '').trim();

    if (!pairingHost || pairingPort == null || !pairingCode) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'pairingHost, pairingPort, and pairingCode are required to pair',
      });
      return;
    }
    if (!isValidPairingCode(pairingCode)) {
      res.status(400).json({
        error: 'invalid_request',
        message: 'Invalid pairing code',
      });
      return;
    }

    try {
      upsertWifiDebug(deviceId, {
        pairingHost,
        pairingPort,
        pairingCode,
        ...(overlay?.host ? {} : { host: pairingHost }),
      });
    } catch (err) {
      res.status(400).json({
        error: 'invalid_request',
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const adb = createAndroidTvAdbService(createProcessRunner());
    const result = await adb.pair(pairingHost, pairingPort, pairingCode);
    if (!result.ok) {
      const raw = (result.stderr || result.stdout || 'pair failed').trim();
      const protocolFault = /protocol fault|couldn't read status message/i.test(raw);
      const detail = protocolFault
        ? raw.slice(0, 400)
        : raw.slice(0, 240);
      res.status(result.timedOut ? 504 : 502).json({
        ok: false,
        error: result.timedOut ? 'adb_timeout' : protocolFault ? 'adb_protocol_fault' : 'pair_failed',
        message: result.timedOut
          ? 'adb pair timed out — reopen pairing on the TV and try again'
          : detail || 'adb pair failed',
      });
      return;
    }
    clearWifiDebugPairingCode(deviceId);
    const merged = getDeviceById(deviceId);
    res.json({
      ok: true,
      message: 'Paired successfully. Use Test Connection with the connect IP/port next.',
      wifiDebug: toWifiDebugPublic(deviceId, { host: merged.host, port: merged.port }),
    });
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.get('/devices/:deviceId/status', async (req, res) => {
  try {
    const status = await getLaunchCoordinator().deviceStatus(String(req.params.deviceId));
    res.json(status);
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.post('/devices/:deviceId/connect', async (req, res) => {
  try {
    const result = await getLaunchCoordinator().connect(String(req.params.deviceId));
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.get('/devices/:deviceId/providers', async (req, res) => {
  try {
    const refresh = String(req.query.refresh || '') === '1' || String(req.query.refresh) === 'true';
    const providers = await getLaunchCoordinator().providers(String(req.params.deviceId), refresh);
    res.json({ providers });
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.post('/devices/:deviceId/launch', async (req, res) => {
  try {
    const body = req.body || {};
    const mediaId = String(body.mediaId || '').trim();
    const mediaType = String(body.mediaType || 'movie').trim() as LaunchMediaInput['mediaType'];
    const provider = String(body.provider || '').trim();
    if (!mediaId || !provider || /[\u0000-\u001f\u007f]/.test(mediaId) || /[\u0000-\u001f\u007f]/.test(provider)) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: 'mediaId and provider are required',
        error: 'invalid_request',
      });
      return;
    }
    if (!['movie', 'tv', 'episode'].includes(mediaType)) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: 'mediaType must be movie, tv, or episode',
        error: 'invalid_request',
      });
      return;
    }

    const media: LaunchMediaInput = {
      mediaId,
      mediaType,
      provider,
      title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
      tmdbId: typeof body.tmdbId === 'number' ? body.tmdbId : null,
      jellyfinId: typeof body.jellyfinId === 'string' ? body.jellyfinId : null,
      seasonNumber: typeof body.seasonNumber === 'number' ? body.seasonNumber : undefined,
      episodeNumber: typeof body.episodeNumber === 'number' ? body.episodeNumber : undefined,
      providerLink:
        body.providerLink && typeof body.providerLink === 'object'
          ? {
              provider: String(body.providerLink.provider || provider),
              discoveryUrl:
                typeof body.providerLink.discoveryUrl === 'string'
                  ? body.providerLink.discoveryUrl
                  : undefined,
              launchUrl: undefined,
              externalContentId:
                typeof body.providerLink.externalContentId === 'string'
                  ? body.providerLink.externalContentId
                  : undefined,
            }
          : undefined,
    };

    const result = await getLaunchCoordinator().launch(String(req.params.deviceId), media);
    if (result.success && media.title) {
      const { setLaunchExpectation } = await import('../lib/upNextLaunchExpectation.js');
      setLaunchExpectation({
        deviceId: String(req.params.deviceId),
        deviceName: result.deviceName,
        provider: media.provider,
        mediaId: media.mediaId,
        mediaType: media.mediaType,
        title: media.title,
        tmdbId: media.tmdbId,
        seasonNumber: media.seasonNumber ?? null,
        episodeNumber: media.episodeNumber ?? null,
      });
      if (media.mediaId) {
        try {
          const { setUpNextLastPlay } = await import('../routes/upNext.js');
          setUpNextLastPlay(media.mediaId, {
            provider: media.provider,
            seasonNumber: media.seasonNumber ?? null,
            episodeNumber: media.episodeNumber ?? null,
          });
        } catch {
          /* ignore */
        }
      }
      const { theaterModeForDeviceLaunch } = await import('../lib/theaterMode.js');
      void theaterModeForDeviceLaunch(String(req.params.deviceId));
    }
    res.status(result.success ? 200 : result.code === 'PACKAGE_NOT_INSTALLED' ? 404 : 502).json(result);
  } catch (err) {
    sendError(res, err);
  }
});

androidTvRouter.post('/devices/:deviceId/remote', async (req, res) => {
  try {
    const action = String(req.body?.action || '') as RemoteAction;
    if (!REMOTE_KEYCODES[action]) {
      res.status(400).json({
        success: false,
        code: 'INVALID_REQUEST',
        message: 'Invalid remote action',
        error: 'invalid_request',
      });
      return;
    }
    const result = await getLaunchCoordinator().remote(String(req.params.deviceId), action);
    res.json(result);
  } catch (err) {
    sendError(res, err);
  }
});
