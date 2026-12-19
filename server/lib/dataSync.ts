/**
 * Peer sync for durable JSON stores (Up Next, Gamebase, corrections)
 * across Pi kiosk + NAS public instances.
 *
 * Auth users stay on the shared auth-service (AUTH_API_URL) — not synced here.
 * config/services.json is deployed via git on each host (or pulled for local dev).
 *
 * Disabled under `npm run dev` unless DATA_SYNC_IN_DEV=1 so a laptop test
 * instance cannot push snapshot edits into production peers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, GAMEBASE_PATH, MY_LIST_PATH, UP_NEXT_PATH, config } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { notifyGamebaseChanged } from './gamebaseSync.js';
import { notifyUpNextChanged } from './upNextSync.js';

export type SyncKind = 'up-next' | 'gamebase' | 'corrections' | 'np-history' | 'my-list' | 'hub-wallpaper';

function dataSyncEnabled(): boolean {
  if (!config.dataSync.peers.length || !config.dataSync.secret) return false;
  if (process.env.NODE_ENV === 'production') return true;
  const flag = (process.env.DATA_SYNC_IN_DEV || '').toLowerCase();
  return flag === '1' || flag === 'true' || flag === 'yes';
}

type SyncMetaEntry = { updatedAt: number; revision: number };
type SyncMeta = Partial<Record<SyncKind, SyncMetaEntry>>;

const META_PATH = path.join(DATA_DIR, 'sync-meta.json');
const CORRECTIONS_PATH = path.join(DATA_DIR, 'now-playing-corrections.json');
const NP_HISTORY_PATH = path.join(DATA_DIR, 'now-playing-history.json');
const HUB_WALLPAPER_STORE_PATH = path.join(DATA_DIR, 'hub-wallpaper.json');

const KIND_PATH: Record<SyncKind, string> = {
  'up-next': UP_NEXT_PATH,
  gamebase: GAMEBASE_PATH,
  corrections: CORRECTIONS_PATH,
  'np-history': NP_HISTORY_PATH,
  'my-list': MY_LIST_PATH,
  'hub-wallpaper': HUB_WALLPAPER_STORE_PATH,
};

const ALL_SYNC_KINDS: SyncKind[] = [
  'up-next',
  'gamebase',
  'corrections',
  'np-history',
  'my-list',
  'hub-wallpaper',
];

let pushing = false;
const applyDepth = { n: 0 };

function readMeta(): SyncMeta {
  try {
    if (!fs.existsSync(META_PATH)) return {};
    return JSON.parse(fs.readFileSync(META_PATH, 'utf8')) as SyncMeta;
  } catch {
    return {};
  }
}

function writeMeta(meta: SyncMeta): void {
  atomicWriteFile(META_PATH, JSON.stringify(meta, null, 2));
}

export function getSyncMeta(kind: SyncKind): SyncMetaEntry {
  const meta = readMeta();
  return meta[kind] || { updatedAt: 0, revision: 0 };
}

/** Record a local write and return the new meta entry. */
export function touchSyncMeta(kind: SyncKind, revision?: number): SyncMetaEntry {
  const meta = readMeta();
  const entry: SyncMetaEntry = {
    updatedAt: Date.now(),
    revision: revision ?? Date.now(),
  };
  meta[kind] = entry;
  writeMeta(meta);
  return entry;
}

export function isApplyingPeerSync(): boolean {
  return applyDepth.n > 0;
}

function filePayload(kind: SyncKind): unknown {
  const filePath = KIND_PATH[kind];
  if (!fs.existsSync(filePath)) {
    if (kind === 'corrections') return {};
    if (kind === 'np-history') return { users: {}, seriesActors: {} };
    if (kind === 'my-list') return { users: {} };
    if (kind === 'hub-wallpaper') return { users: {} };
    return { items: [] };
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
}

export type SyncEnvelope = {
  kind: SyncKind;
  updatedAt: number;
  revision: number;
  payload: unknown;
};

export function buildEnvelope(kind: SyncKind): SyncEnvelope {
  const meta = getSyncMeta(kind);
  return {
    kind,
    updatedAt: meta.updatedAt || (fs.existsSync(KIND_PATH[kind]) ? fs.statSync(KIND_PATH[kind]).mtimeMs : 0),
    revision: meta.revision || Date.now(),
    payload: filePayload(kind),
  };
}

/** Last-write-wins: apply peer when newer updatedAt (or same time, higher revision). */
export function shouldApplyPeer(
  local: SyncMetaEntry,
  incoming: { updatedAt: number; revision: number }
): boolean {
  if (!incoming.updatedAt) return true;
  if (!local.updatedAt) return true;
  if (incoming.updatedAt > local.updatedAt) return true;
  if (incoming.updatedAt < local.updatedAt) return false;
  return (incoming.revision || 0) > (local.revision || 0);
}

/** Apply peer payload if newer than local (last-write-wins by updatedAt). */
export function applyPeerEnvelope(env: SyncEnvelope): { applied: boolean; reason: string } {
  if (!env || !env.kind || !(env.kind in KIND_PATH)) {
    return { applied: false, reason: 'invalid_kind' };
  }
  const local = getSyncMeta(env.kind);
  if (!shouldApplyPeer(local, { updatedAt: env.updatedAt || 0, revision: env.revision || 0 })) {
    return { applied: false, reason: 'stale' };
  }

  applyDepth.n += 1;
  try {
    const filePath = KIND_PATH[env.kind];

    if (env.kind === 'hub-wallpaper') {
      // Per-account LWW merge — never replace the whole store (empty peer must not wipe customs).
      let localStore: { users?: Record<string, { updatedAt?: number; webpBase64?: string | null }> } = {
        users: {},
      };
      try {
        if (fs.existsSync(filePath)) {
          localStore = JSON.parse(fs.readFileSync(filePath, 'utf8')) as typeof localStore;
        }
      } catch {
        localStore = { users: {} };
      }
      const incoming = (env.payload || {}) as typeof localStore;
      const mergedUsers: Record<string, { updatedAt: number; webpBase64: string | null }> = {};
      // Start from local entries
      for (const [key, entry] of Object.entries(localStore.users || {})) {
        if (!entry || typeof entry.updatedAt !== 'number') continue;
        if (entry.webpBase64 === null || typeof entry.webpBase64 === 'string') {
          mergedUsers[key] = {
            updatedAt: entry.updatedAt,
            webpBase64: entry.webpBase64 ?? null,
          };
        }
      }
      for (const [key, entry] of Object.entries(incoming.users || {})) {
        if (!entry || typeof entry.updatedAt !== 'number') continue;
        if (!(entry.webpBase64 === null || typeof entry.webpBase64 === 'string')) continue;
        const cur = mergedUsers[key];
        if (!cur || entry.updatedAt >= cur.updatedAt) {
          mergedUsers[key] = {
            updatedAt: entry.updatedAt,
            webpBase64: entry.webpBase64 ?? null,
          };
        }
      }
      atomicWriteFile(filePath, JSON.stringify({ users: mergedUsers }, null, 2));
      const meta = readMeta();
      meta[env.kind] = {
        updatedAt: env.updatedAt || Date.now(),
        revision: env.revision || Date.now(),
      };
      writeMeta(meta);
      void import('./hubWallpaper.js').then((m) => {
        try {
          m.rematerializeHubWallpapersFromStore();
        } catch (err) {
          console.warn(
            '[data-sync] rematerialize hub-wallpaper:',
            err instanceof Error ? err.message : err
          );
        }
      });
      return { applied: true, reason: 'ok' };
    }

    atomicWriteFile(filePath, JSON.stringify(env.payload, null, 2));
    const meta = readMeta();
    meta[env.kind] = { updatedAt: env.updatedAt || Date.now(), revision: env.revision || Date.now() };
    writeMeta(meta);
    if (env.kind === 'up-next') notifyUpNextChanged();
    if (env.kind === 'gamebase') notifyGamebaseChanged();
    return { applied: true, reason: 'ok' };
  } finally {
    applyDepth.n -= 1;
  }
}

async function pushEnvelope(peerBase: string, env: SyncEnvelope): Promise<void> {
  const secret = config.dataSync.secret;
  if (!secret) return;
  const url = `${peerBase.replace(/\/$/, '')}/api/internal/sync`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${secret}`,
      Accept: 'application/json',
    },
    body: JSON.stringify(env),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.warn(`[data-sync] push ${env.kind} → ${peerBase} failed: ${res.status} ${text}`);
  }
}

/** After a local mutation, fan-out to peers (no-op while applying peer data). */
export function publishLocalChange(kind: SyncKind, revision?: number): void {
  if (isApplyingPeerSync()) return;
  const entry = touchSyncMeta(kind, revision);
  if (!dataSyncEnabled()) return;
  const peers = config.dataSync.peers;
  if (pushing) {
    // Still schedule — coalesced by latest file contents at push time.
  }
  const env: SyncEnvelope = {
    kind,
    updatedAt: entry.updatedAt,
    revision: entry.revision,
    payload: filePayload(kind),
  };
  void (async () => {
    pushing = true;
    try {
      await Promise.all(peers.map((peer) => pushEnvelope(peer, env)));
    } finally {
      pushing = false;
    }
  })();
}

async function pullKind(peerBase: string, kind: SyncKind): Promise<void> {
  const secret = config.dataSync.secret;
  if (!secret) return;
  const url = `${peerBase.replace(/\/$/, '')}/api/internal/sync/${kind}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${secret}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return;
  const env = (await res.json()) as SyncEnvelope;
  applyPeerEnvelope(env);
}

/** Pull all kinds from all peers (startup + interval). */
export async function pullFromPeers(kinds: SyncKind[] = ALL_SYNC_KINDS): Promise<void> {
  const peers = config.dataSync.peers;
  if (!peers.length || !config.dataSync.secret) return;
  for (const peer of peers) {
    for (const kind of kinds) {
      try {
        await pullKind(peer, kind);
      } catch (err) {
        console.warn(`[data-sync] pull ${kind} from ${peer}:`, err instanceof Error ? err.message : err);
      }
    }
  }
}

let pullTimer: ReturnType<typeof setInterval> | null = null;

export function startDataSyncLoop(): void {
  if (!config.dataSync.peers.length || !config.dataSync.secret) {
    console.log('data-sync: disabled (set DATA_SYNC_PEERS + DATA_SYNC_SECRET)');
    return;
  }
  if (!dataSyncEnabled()) {
    // Dev: pull account wallpaper only (no push) so phone→NAS uploads appear on laptop.
    console.log(
      'data-sync: push disabled in development; pulling hub-wallpaper from peers only (DATA_SYNC_IN_DEV=1 for full sync)'
    );
    void pullFromPeers(['hub-wallpaper']);
    const ms = Math.max(5_000, config.dataSync.pullIntervalMs);
    pullTimer = setInterval(() => {
      void pullFromPeers(['hub-wallpaper']);
    }, ms);
    pullTimer.unref?.();
    return;
  }
  console.log(`data-sync: peers=${config.dataSync.peers.join(',')}`);
  void pullFromPeers();
  const ms = Math.max(5_000, config.dataSync.pullIntervalMs);
  pullTimer = setInterval(() => {
    void pullFromPeers();
  }, ms);
  pullTimer.unref?.();
}

export function stopDataSyncLoop(): void {
  if (pullTimer) {
    clearInterval(pullTimer);
    pullTimer = null;
  }
}
