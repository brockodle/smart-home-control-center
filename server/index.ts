import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { config, FRONTEND_DIST, ROOT_DIR, DATA_DIR, ensurePersistentDataDir } from './config.js';
import { isAllowedOrigin, isLanOrigin } from './lib/net.js';
import { healthRouter } from './routes/health.js';
import { haRouter } from './routes/ha.js';
import { nowPlayingRouter } from './routes/nowPlaying.js';
import { jellyfinRouter } from './routes/jellyfin.js';
import { audiobookshelfRouter } from './routes/audiobookshelf.js';
import { audibleSyncRouter } from './routes/audibleSync.js';
import { immichRouter } from './routes/immich.js';
import { cinemaRouter } from './routes/cinema.js';
import { decoRouter } from './routes/deco.js';
import { upNextRouter } from './routes/upNext.js';
import { myListRouter } from './routes/myList.js';
import { gamebaseRouter } from './routes/gamebase.js';
import { imageProxyRouter } from './routes/imageProxy.js';
import { authRouter } from './routes/auth.js';
import { internalSyncRouter } from './routes/internalSync.js';
import { requireAuth } from './middleware/requireAuth.js';
import { requireAllowedOrigin } from './middleware/requireAllowedOrigin.js';
import { attachHaWsProxy } from './haWsProxy.js';
import { androidTvRouter } from './android-tv/androidTvRoutes.js';
import { rokuRouter } from './roku/rokuRoutes.js';
import { assistantCommandRouter } from './routes/assistantCommand.js';
import { lanCamerasRouter } from './routes/lanCameras.js';
import { weatherRouter } from './routes/weather.js';
import { healthOpsRouter } from './routes/healthOps.js';
import { relaxRouter } from './routes/relax.js';
import { automationsRouter } from './routes/automations.js';
import { kioskDisplayRouter } from './routes/kioskDisplay.js';
import { hubWallpaperRouter } from './routes/hubWallpaper.js';
import { homeTodayRouter } from './routes/homeToday.js';
import { startDataSyncLoop, stopDataSyncLoop } from './lib/dataSync.js';
import { staticAssetCacheHeaders } from './lib/staticCache.js';
import { startUpNextNowPlayingSync, stopUpNextNowPlayingSync } from './lib/upNextNowPlayingSync.js';
import {
  startAbsCastProgressSync,
  stopAbsCastProgressSync,
} from './lib/absCastProgress.js';
import {
  startMaintenanceReconciler,
  stopMaintenanceReconciler,
} from './lib/maintenanceReconciler.js';
import {
  startRelaxSyncLoop,
  stopRelaxSyncLoop,
} from './lib/relaxSyncSession.js';
import {
  startJellyfinCastQueueSync,
  stopJellyfinCastQueueSync,
} from './lib/jellyfinCastQueue.js';
import {
  startAudibleProgressSync,
  stopAudibleProgressSync,
} from './lib/audibleProgressSync.js';

ensurePersistentDataDir();

const app = express();

if (config.trustProxy !== false) {
  app.set('trust proxy', config.trustProxy);
}

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        // Cloudflare Web Analytics injects beacon.min.js on proxied HTTPS hosts.
        'script-src': ["'self'", 'https://static.cloudflareinsights.com'],
        'img-src': ["'self'", 'data:', 'blob:', 'https:'],
        'media-src': ["'self'", 'blob:', 'mediastream:'],
        'connect-src': [
          "'self'",
          'ws:',
          'wss:',
          'https://cloudflareinsights.com',
          'https://*.cloudflareinsights.com',
        ],
        'frame-ancestors': ["'none'"],
        'object-src': ["'none'"],
        // Helmet default breaks Pi/LAN HTTP: browser upgrades /picontrol/assets to https://…:3000
        // and fails with ERR_SSL_PROTOCOL_ERROR. Public tunnel is already HTTPS end-to-end.
        'upgrade-insecure-requests': null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // COOP is ignored (and warns) on HTTP LAN IPs — only meaningful on HTTPS / localhost.
    // Set conditionally below so Pi `http://192.168.x.x:3000` stays quiet; public HTTPS keeps it.
    crossOriginOpenerPolicy: false,
    originAgentCluster: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  })
);

/** Browsers only honor COOP / Origin-Agent-Cluster on potentially trustworthy origins. */
app.use((req, res, next) => {
  const host = String(req.hostname || '');
  const trustworthy =
    req.secure === true ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]';
  if (trustworthy) {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Origin-Agent-Cluster', '?1');
  }
  next();
});

app.use(
  cors({
    origin(origin, cb) {
      if (isAllowedOrigin(origin, config.publicOrigins) || isLanOrigin(origin)) {
        cb(null, origin || true);
      } else {
        cb(null, false);
      }
    },
    credentials: true,
  })
);
app.use(cookieParser());
app.use(express.json({ limit: '12mb' })); // hub-wallpaper peer sync payloads are base64 WebP
app.use(requireAllowedOrigin);

// Serve self-hosted fonts from public/ in both dev and prod
app.use(
  '/fonts',
  express.static(path.join(ROOT_DIR, 'public/fonts'), {
    setHeaders: staticAssetCacheHeaders,
  })
);

/**
 * Mount API under `/api` (kiosk / site root) and `/picontrol/api` (SPA base when the
 * reverse proxy does not strip the prefix — matches `withAppBase('/api/…')`).
 */
function mountApi(prefix: '' | '/picontrol') {
  const p = `${prefix}/api`;
  app.use(`${p}/health`, healthRouter);
  app.use(`${p}/health/ops`, requireAuth, healthOpsRouter);
  app.use(`${p}/auth`, authRouter);
  /** Peer sync (Pi ↔ NAS) — bearer DATA_SYNC_SECRET, not user JWT. */
  app.use(`${p}/internal`, internalSyncRouter);

  app.use(`${p}/ha`, requireAuth, nowPlayingRouter);
  app.use(`${p}/ha`, requireAuth, haRouter);
  app.use(`${p}/jellyfin`, requireAuth, jellyfinRouter);
  app.use(`${p}/audiobookshelf`, requireAuth, audiobookshelfRouter);
  app.use(`${p}/audible-sync`, requireAuth, audibleSyncRouter);
  app.use(`${p}/immich`, requireAuth, immichRouter);
  app.use(`${p}/cinema`, requireAuth, cinemaRouter);
  app.use(`${p}/deco`, requireAuth, decoRouter);
  app.use(`${p}/up-next`, requireAuth, upNextRouter);
  app.use(`${p}/my-list`, requireAuth, myListRouter);
  app.use(`${p}/gamebase`, requireAuth, gamebaseRouter);
  app.use(`${p}/image-proxy`, requireAuth, imageProxyRouter);
  app.use(`${p}/android-tv`, requireAuth, androidTvRouter);
  app.use(`${p}/roku`, requireAuth, rokuRouter);
  app.use(`${p}/assistant-command`, requireAuth, assistantCommandRouter);
  app.use(`${p}/lan-cameras`, requireAuth, lanCamerasRouter);
  app.use(`${p}/weather`, requireAuth, weatherRouter);
  app.use(`${p}/relax`, requireAuth, relaxRouter);
  app.use(`${p}/automations`, requireAuth, automationsRouter);
  app.use(`${p}/kiosk`, requireAuth, kioskDisplayRouter);
  app.use(`${p}/hub-wallpaper`, requireAuth, hubWallpaperRouter);
  app.use(`${p}/home`, requireAuth, homeTodayRouter);
}

mountApi('');
mountApi('/picontrol');

// SPA + public base: always trailing-slash (including bare `/picontrol`).
// Runs even when dist is missing so local `:3000/picontrol` still redirects.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path || '/';
  if (p.startsWith('/api/') || p.startsWith('/picontrol/api/')) return next();
  if (p === '/') return next();
  const last = p.split('/').pop() || '';
  if (last.includes('.')) return next();
  if (p.endsWith('/')) return next();
  const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  return res.redirect(308, `${p}/${q}`);
});

if (fs.existsSync(FRONTEND_DIST)) {
  // Vite base is `/picontrol/`; mount there for asset URLs. Also mount at `/`
  // so Pi/kiosk can open the app at the site root (same index.html).
  const staticOpts = { index: false as const, setHeaders: staticAssetCacheHeaders };
  app.use('/picontrol', express.static(FRONTEND_DIST, staticOpts));
  app.use(express.static(FRONTEND_DIST, staticOpts));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/picontrol/api/')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
  });
}

// Avoid leaking stack traces from unexpected errors.
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'internal_error' });
});

const server = app.listen(config.port, config.host, () => {
  console.log(`touchscreen-home on http://${config.host}:${config.port}`);
  console.log(`jellyfin api base: ${config.jellyfin.url}`);
  console.log(`persistent data: ${DATA_DIR}`);
  console.log(
    `auth api: ${config.auth.apiUrl} (${config.auth.configured ? 'JWT configured' : 'NOT CONFIGURED — set JWT_SECRET'})`
  );
  console.log(`public origins: ${config.publicOrigins.join(', ') || '(none)'}`);
  if (config.androidTv.enabled) {
    console.log(`android-tv adb: ${config.androidTv.adbExecutable}`);
  }
  if (config.roku.enabled) {
    console.log(`roku ecp: enabled (timeout ${config.roku.timeoutMs}ms)`);
  }
  startUpNextNowPlayingSync();
  startAbsCastProgressSync();
  startJellyfinCastQueueSync();
  startAudibleProgressSync();
  startDataSyncLoop();
  startMaintenanceReconciler();
  startRelaxSyncLoop();
});

attachHaWsProxy(server);

server.keepAliveTimeout = 5000;
server.headersTimeout = 6000;

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received — shutting down…`);
  stopUpNextNowPlayingSync();
  stopAbsCastProgressSync();
  stopJellyfinCastQueueSync();
  stopAudibleProgressSync();
  stopDataSyncLoop();
  stopMaintenanceReconciler();
  stopRelaxSyncLoop();
  server.close((err) => {
    if (err) console.error(err);
    process.exit(err ? 1 : 0);
  });
  setTimeout(() => {
    console.error('Forced exit after shutdown timeout');
    process.exit(1);
  }, 2000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
