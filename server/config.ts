import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

// Prefer repo .env over any empty/stale shell exports (tsx watch does not reload .env alone).
// Docker sets DOTENV_NO_OVERRIDE=1 so Compose environment wins over a mounted .env.
dotenv.config({
  path: process.env.DOTENV_CONFIG_PATH || path.join(ROOT_DIR, '.env'),
  override: process.env.DOTENV_NO_OVERRIDE !== '1',
});

export const CONFIG_PATH = path.join(ROOT_DIR, 'config/services.json');
export const FRONTEND_DIST = path.join(ROOT_DIR, 'dist');

/** Legacy in-repo path (pre-external data dir). */
export const LEGACY_DATA_DIR = path.join(ROOT_DIR, 'data');

/**
 * Persistent app data lives outside the repo so rebuilds/wipes don't lose it.
 * Override with DATA_DIR in .env (absolute path recommended).
 */
export const DATA_DIR = path.resolve(
  process.env.DATA_DIR || path.join(os.homedir(), 'touchscreen-home-data')
);
export const UP_NEXT_PATH = path.join(DATA_DIR, 'up-next.json');
export const GAMEBASE_PATH = path.join(DATA_DIR, 'gamebase.json');
export const MY_LIST_PATH = path.join(DATA_DIR, 'my-list.json');

/** Ensure external data dir exists; migrate once from legacy repo data/. */
export function ensurePersistentDataDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const legacyUpNext = path.join(LEGACY_DATA_DIR, 'up-next.json');
  if (!fs.existsSync(UP_NEXT_PATH) && fs.existsSync(legacyUpNext)) {
    fs.copyFileSync(legacyUpNext, UP_NEXT_PATH);
    console.log(`Migrated up-next.json → ${UP_NEXT_PATH}`);
  }

  const legacyGamebase = path.join(LEGACY_DATA_DIR, 'gamebase.json');
  if (!fs.existsSync(GAMEBASE_PATH) && fs.existsSync(legacyGamebase)) {
    fs.copyFileSync(legacyGamebase, GAMEBASE_PATH);
    console.log(`Migrated gamebase.json → ${GAMEBASE_PATH}`);
  }
}

function normalizeJellyfinUrl(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  let url = trimmed.replace(/\/$/, '');
  if (!/\/jellyfin$/i.test(url)) {
    url = `${url}/jellyfin`;
  }
  return url;
}

function env(name: string, fallback = ''): string {
  return (process.env[name] ?? fallback).trim();
}

/** Used when HOMELAB_SSH_HOST is the alias "homelab" and no env host is set. */
const HOMELAB_DEFAULT_SSH_HOST = '';

export function resolveHomelabSshHost(raw: string): string {
  const trimmed = (raw || '').trim();
  const lower = trimmed.toLowerCase();
  if (!lower || lower === 'local' || lower === 'localhost' || lower === '127.0.0.1') {
    return trimmed || 'local';
  }
  if (lower === 'homelab') return HOMELAB_DEFAULT_SSH_HOST;
  return trimmed;
}

/** Prefer configured key, then common Pi/laptop paths (~/.ssh/homelab). */
export function resolveHomelabSshIdentity(configured = env('HOMELAB_SSH_IDENTITY')): string {
  const home = os.homedir();
  const candidates = [
    configured,
    path.join(home, '.ssh', 'homelab'),
    path.join(home, '.ssh', 'id_ed25519_homelab'),
    path.join(home, '.ssh', 'id_ed25519'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // try next
    }
  }
  return configured || '';
}

/** Resolve `adb` from env, PATH, or common Android SDK install locations. */
export function resolveAdbExecutable(configured = env('ANDROID_TV_ADB_EXECUTABLE', 'adb') || 'adb'): string {
  const candidates: string[] = [];
  if (configured) candidates.push(configured);
  if (configured !== 'adb') candidates.push('adb');

  const home = os.homedir();
  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '';
  if (androidHome) {
    candidates.push(path.join(androidHome, 'platform-tools', 'adb'));
  }
  candidates.push(
    path.join(home, 'Android', 'Sdk', 'platform-tools', 'adb'),
    path.join(home, 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
    '/usr/lib/android-sdk/platform-tools/adb',
    '/opt/android-sdk/platform-tools/adb'
  );

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      // Absolute / relative file that exists
      if (candidate.includes('/') || candidate.includes('\\')) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        continue;
      }
      // Bare command name — prefer an explicit file we can find via common PATH dirs
      const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
      for (const dir of pathDirs) {
        const full = path.join(dir, candidate);
        if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
      }
    } catch {
      // ignore and try next
    }
  }
  return configured || 'adb';
}

export const config = {
  port: Number(env('PORT', '3000') || 3000),
  host: env('HOST', '0.0.0.0') || '0.0.0.0',
  ha: {
    url: env('HA_URL').replace(/\/$/, ''),
    token: env('HA_TOKEN'),
  },
  jellyfin: {
    url: normalizeJellyfinUrl(env('JELLYFIN_URL')),
    apiKey: env('JELLYFIN_API_KEY'),
    userId: env('JELLYFIN_USER_ID'),
  },
  audiobookshelf: {
    url: env('AUDIOBOOKSHELF_URL').replace(/\/$/, ''),
    apiKey: env('AUDIOBOOKSHELF_API_KEY'),
  },
  /** Libation / Audible sync UI on the NAS (liberate + library export). */
  audibleSync: {
    url: env('AUDIBLE_SYNC_URL').replace(/\/$/, ''),
  },

  immich: {
    url: env('IMMICH_URL').replace(/\/$/, ''),
    apiKey: env('IMMICH_API_KEY'),
  },
  /** µStreamer base URL (Pi Zero Forest cam). Empty disables the lan camera entry. */
  forestCam: {
    url: env('FOREST_CAM_URL').replace(/\/$/, ''),
  },
  cinema: {
    url: env('CINEMA_URL').replace(/\/$/, ''),
  },
  deco: {
    url: env('DECO_URL').replace(/\/$/, ''),
    username: env('DECO_USERNAME', 'admin') || 'admin',
    password: env('DECO_PASSWORD'),
  },
  tmdb: {
    apiKey: env('TMDB_API_KEY'),
    accessToken: env('TMDB_ACCESS_TOKEN'),
    watchRegion: env('TMDB_WATCH_REGION', 'US') || 'US',
  },
  tvdb: {
    apiKey: env('TVDB_API_KEY'),
  },
  youtube: {
    apiKey: env('YOUTUBE_API_KEY'),
  },
  igdb: {
    clientId: env('IGDB_CLIENT_ID') || env('TWITCH_CLIENT_ID'),
    clientSecret: env('IGDB_CLIENT_SECRET') || env('TWITCH_CLIENT_SECRET'),
    get configured() {
      return Boolean(this.clientId && this.clientSecret);
    },
  },
  homelab: {
    sshHost: resolveHomelabSshHost(env('HOMELAB_SSH_HOST', HOMELAB_DEFAULT_SSH_HOST) || HOMELAB_DEFAULT_SSH_HOST),
    sshIdentity: resolveHomelabSshIdentity(),
  },
  auth: {
    apiUrl: env('AUTH_API_URL').replace(/\/$/, ''),
    jwtSecret: env('JWT_SECRET'),
    cookieName: env('AUTH_COOKIE_NAME', 'touchscreen_session') || 'touchscreen_session',
    /** auto | true | false — Secure cookies when request is HTTPS (via trust proxy). */
    cookieSecure: (env('AUTH_COOKIE_SECURE', 'auto') || 'auto').toLowerCase(),
    /** Session length for HTTPS / public clients (days). */
    cookieMaxAgeDaysSecure: Number(env('AUTH_COOKIE_MAX_AGE_DAYS_SECURE', '7') || 7),
    /** Session length for plain HTTP LAN / kiosk (days). */
    cookieMaxAgeDaysLan: Number(env('AUTH_COOKIE_MAX_AGE_DAYS_LAN', '30') || 30),
    get configured() {
      return Boolean(this.apiUrl && this.jwtSecret);
    },
  },
  /** Comma-separated allowed public origins (e.g. https://cinema.example.com). */
  publicOrigins: (env('PUBLIC_ORIGIN') || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean),
  trustProxy: (() => {
    const raw = env('TRUST_PROXY', '1') || '1';
    if (raw === 'false' || raw === '0') return false as const;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 1;
  })(),
  /** Bidirectional JSON store sync between Pi + NAS instances. */
  dataSync: {
    peers: (env('DATA_SYNC_PEERS') || '')
      .split(',')
      .map((s) => s.trim().replace(/\/$/, ''))
      .filter(Boolean),
    secret: env('DATA_SYNC_SECRET'),
    pullIntervalMs: Number(env('DATA_SYNC_PULL_INTERVAL_MS', '15000') || 15000),
  },
  /**
   * Shared secret for Home Cinema → Now Playing notify.
   * Falls back to DATA_SYNC_SECRET when unset.
   */
  npNotify: {
    secret: env('NP_NOTIFY_SECRET') || env('DATA_SYNC_SECRET'),
  },
  androidTv: {
    adbExecutable: resolveAdbExecutable(),
    timeoutMs: Number(env('ANDROID_TV_ADB_TIMEOUT_MS', '10000') || 10000),
    enabled: env('ANDROID_TV_ADB_ENABLED', 'true').toLowerCase() !== 'false',
  },
  roku: {
    enabled: env('ROKU_ECP_ENABLED', 'true').toLowerCase() !== 'false',
    timeoutMs: Number(env('ROKU_ECP_TIMEOUT_MS', '5000') || 5000),
  },
};
