import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { publishLocalChange } from './dataSync.js';
import { optimizeImageBuffer } from './imageOptimize.js';

const DIR = path.join(DATA_DIR, 'hub-wallpaper');
const STORE_PATH = path.join(DATA_DIR, 'hub-wallpaper.json');
const DEFAULT_PUBLIC_URL = '/hub-window-default.jpg';
const MAX_EDGE = 1920;
const WEBP_QUALITY = 82;

/**
 * Account wallpaper entry. Last-write-wins across devices via updatedAt.
 * webpBase64=null is an explicit “use default” tombstone (reset syncs too).
 */
export type HubWallpaperUserEntry = {
  updatedAt: number;
  webpBase64: string | null;
};

export type HubWallpaperStore = {
  users: Record<string, HubWallpaperUserEntry>;
};

export function hubWallpaperDir(): string {
  fs.mkdirSync(DIR, { recursive: true });
  return DIR;
}

/** Safe filename stem from username (no path traversal). */
export function safeWallpaperUserKey(username: string): string {
  const raw = String(username || '').trim().toLowerCase();
  const cleaned = raw.replace(/[^a-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 64);
  return cleaned || 'user';
}

export function userWallpaperPath(username: string): string {
  return path.join(hubWallpaperDir(), `${safeWallpaperUserKey(username)}.webp`);
}

export function hubWallpaperStorePath(): string {
  return STORE_PATH;
}

function emptyStore(): HubWallpaperStore {
  return { users: {} };
}

function normalizeEntry(entry: unknown): HubWallpaperUserEntry | null {
  if (!entry || typeof entry !== 'object') return null;
  const e = entry as Partial<HubWallpaperUserEntry>;
  const updatedAt = Number(e.updatedAt) || Date.now();
  if (e.webpBase64 === null) return { updatedAt, webpBase64: null };
  if (typeof e.webpBase64 === 'string' && e.webpBase64.length > 0) {
    return { updatedAt, webpBase64: e.webpBase64 };
  }
  return null;
}

/** Load account wallpaper store (migrates legacy per-user .webp files once). */
export function loadHubWallpaperStore(): HubWallpaperStore {
  let store = emptyStore();
  let hadStoreFile = false;
  try {
    if (fs.existsSync(STORE_PATH)) {
      hadStoreFile = true;
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<HubWallpaperStore>;
      const users =
        raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users) ? raw.users : {};
      for (const [key, entry] of Object.entries(users)) {
        const normalized = normalizeEntry(entry);
        if (normalized) store.users[key] = normalized;
      }
    }
  } catch {
    store = emptyStore();
    hadStoreFile = false;
  }

  // Merge any legacy .webp files not yet represented (or older than file mtime).
  const merged = mergeLegacyWallpaperFiles(store);
  if (!hadStoreFile || merged.dirty) {
    if (Object.keys(merged.store.users).length || merged.dirty) {
      saveHubWallpaperStore(merged.store, { publish: !hadStoreFile || merged.dirty });
    }
  }
  return merged.store;
}

function mergeLegacyWallpaperFiles(store: HubWallpaperStore): {
  store: HubWallpaperStore;
  dirty: boolean;
} {
  let dirty = false;
  const next: HubWallpaperStore = { users: { ...store.users } };
  try {
    hubWallpaperDir();
    for (const name of fs.readdirSync(DIR)) {
      if (!name.endsWith('.webp')) continue;
      const key = name.slice(0, -'.webp'.length);
      const full = path.join(DIR, name);
      let mtime = Date.now();
      let buf: Buffer;
      try {
        mtime = fs.statSync(full).mtimeMs || Date.now();
        buf = fs.readFileSync(full);
      } catch {
        continue;
      }
      if (buf.length < 32) continue;
      const existing = next.users[key];
      // Tombstone newer than file → keep default. Custom entry newer/equal → keep.
      if (existing && existing.updatedAt >= mtime) continue;
      next.users[key] = {
        updatedAt: mtime,
        webpBase64: buf.toString('base64'),
      };
      dirty = true;
    }
  } catch {
    return { store: next, dirty };
  }
  return { store: next, dirty };
}

function saveHubWallpaperStore(
  store: HubWallpaperStore,
  opts?: { publish?: boolean; revision?: number }
): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(STORE_PATH, JSON.stringify(store, null, 2));
  if (opts?.publish !== false) {
    publishLocalChange('hub-wallpaper', opts?.revision);
  }
}

/** Materialize disk cache for fast image responses (store remains source of truth). */
function materializeUserFile(usernameOrKey: string, webp: Buffer): void {
  hubWallpaperDir();
  const key = safeWallpaperUserKey(usernameOrKey);
  fs.writeFileSync(path.join(DIR, `${key}.webp`), webp);
}

function removeUserFile(usernameOrKey: string): void {
  const key = safeWallpaperUserKey(usernameOrKey);
  const p = path.join(DIR, `${key}.webp`);
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    /* ignore */
  }
}

export function userHasCustomWallpaper(username: string): boolean {
  const key = safeWallpaperUserKey(username);
  const entry = loadHubWallpaperStore().users[key];
  return Boolean(entry?.webpBase64);
}

export function defaultHubWallpaperUrl(): string {
  return DEFAULT_PUBLIC_URL;
}

/** Auth-relative image URL for the current user (or default). */
export function hubWallpaperMeta(
  username: string,
  bust?: number
): {
  url: string;
  isDefault: boolean;
  updatedAt: number | null;
} {
  const key = safeWallpaperUserKey(username);
  const entry = loadHubWallpaperStore().users[key];
  if (entry?.webpBase64) {
    const updatedAt = entry.updatedAt || Date.now();
    const q = bust != null ? bust : updatedAt;
    return {
      url: `/api/hub-wallpaper/image?v=${q}`,
      isDefault: false,
      updatedAt,
    };
  }
  return {
    url: DEFAULT_PUBLIC_URL,
    isDefault: true,
    // Tombstone updatedAt so clients can last-write-wins against stale custom images.
    updatedAt: entry?.updatedAt ?? null,
  };
}

export async function writeUserWallpaper(
  username: string,
  input: Buffer
): Promise<{ bytes: number; updatedAt: number }> {
  hubWallpaperDir();
  const key = safeWallpaperUserKey(username);
  // Source key MUST include content hash — a username-only key returned the first
  // upload forever from image-cache (re-uploads looked like no-ops).
  const contentHash = crypto.createHash('sha1').update(input).digest('hex').slice(0, 20);
  const optimized = await optimizeImageBuffer(
    input,
    `hub-wallpaper-master:${key}:${contentHash}`,
    {
      width: MAX_EDGE,
      quality: WEBP_QUALITY,
      maxWidth: MAX_EDGE,
    }
  );
  const buffer = optimized.buffer;

  const updatedAt = Date.now();
  const store = loadHubWallpaperStore();
  store.users[key] = {
    updatedAt,
    webpBase64: buffer.toString('base64'),
  };
  saveHubWallpaperStore(store, { revision: updatedAt });
  materializeUserFile(key, buffer);
  return { bytes: buffer.length, updatedAt };
}

/** Reset to default for this account — publishes a tombstone so peers drop custom art. */
export function deleteUserWallpaper(username: string): boolean {
  const key = safeWallpaperUserKey(username);
  const store = loadHubWallpaperStore();
  const hadCustom = Boolean(store.users[key]?.webpBase64);
  const updatedAt = Date.now();
  store.users[key] = { updatedAt, webpBase64: null };
  saveHubWallpaperStore(store, { revision: updatedAt });
  removeUserFile(key);
  return hadCustom;
}

export function readUserWallpaper(username: string): Buffer | null {
  const key = safeWallpaperUserKey(username);
  const entry = loadHubWallpaperStore().users[key];
  if (entry?.webpBase64 === null) return null;
  if (entry?.webpBase64) {
    try {
      const buf = Buffer.from(entry.webpBase64, 'base64');
      if (buf.length >= 32) {
        try {
          if (!fs.existsSync(userWallpaperPath(username))) {
            materializeUserFile(key, buf);
          }
        } catch {
          /* ignore */
        }
        return buf;
      }
    } catch {
      /* fall through */
    }
  }
  // Legacy file-only fallback (pre-store installs)
  const p = userWallpaperPath(username);
  try {
    if (!fs.existsSync(p)) return null;
    return fs.readFileSync(p);
  } catch {
    return null;
  }
}

/** After peer sync, materialize customs and honor tombstones — never wipe unknown files. */
export function rematerializeHubWallpapersFromStore(): void {
  let store = emptyStore();
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as Partial<HubWallpaperStore>;
      const users =
        raw.users && typeof raw.users === 'object' && !Array.isArray(raw.users) ? raw.users : {};
      for (const [key, entry] of Object.entries(users)) {
        const normalized = normalizeEntry(entry);
        if (normalized) store.users[key] = normalized;
      }
    }
  } catch {
    store = emptyStore();
  }

  hubWallpaperDir();
  for (const [key, entry] of Object.entries(store.users)) {
    if (!entry?.webpBase64) {
      // Explicit account reset — remove disk cache for this user only.
      removeUserFile(key);
      continue;
    }
    try {
      const buf = Buffer.from(entry.webpBase64, 'base64');
      if (buf.length < 32) continue;
      fs.writeFileSync(path.join(DIR, `${key}.webp`), buf);
    } catch {
      /* ignore bad entry */
    }
  }
}

/**
 * Per-account last-write-wins merge (upload or reset tombstone).
 * Used when applying peer sync so an empty laptop store cannot wipe NAS customs.
 */
export function mergeHubWallpaperStores(
  local: HubWallpaperStore,
  incoming: HubWallpaperStore
): HubWallpaperStore {
  const out: HubWallpaperStore = { users: { ...local.users } };
  for (const [key, entry] of Object.entries(incoming.users || {})) {
    const normalized = normalizeEntry(entry);
    if (!normalized) continue;
    const cur = out.users[key];
    if (!cur || normalized.updatedAt >= cur.updatedAt) {
      out.users[key] = normalized;
    }
  }
  return out;
}

/** Apply a peer hub-wallpaper payload onto the local store (merge, then rematerialize). */
export function applyHubWallpaperPeerPayload(payload: unknown): void {
  const incomingUsers =
    payload &&
    typeof payload === 'object' &&
    (payload as HubWallpaperStore).users &&
    typeof (payload as HubWallpaperStore).users === 'object'
      ? (payload as HubWallpaperStore)
      : emptyStore();
  const local = loadHubWallpaperStore();
  const merged = mergeHubWallpaperStores(local, incomingUsers);
  // Persist without re-publishing (we're applying a peer write).
  saveHubWallpaperStore(merged, { publish: false });
  rematerializeHubWallpapersFromStore();
}
