import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { bumpNpChromeRevision } from './nowPlayingChromeSync.js';

const PATH = `${DATA_DIR}/now-playing-preferences.json`;

export type NowPlayingPreferences = {
  /** username → preferred HA media_player entity id */
  preferredEntities: Record<string, string>;
};

function empty(): NowPlayingPreferences {
  return { preferredEntities: {} };
}

export function loadNowPlayingPreferences(): NowPlayingPreferences {
  try {
    if (!fs.existsSync(PATH)) return empty();
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as Partial<NowPlayingPreferences>;
    return {
      preferredEntities:
        raw.preferredEntities && typeof raw.preferredEntities === 'object'
          ? raw.preferredEntities
          : {},
    };
  } catch {
    return empty();
  }
}

function save(store: NowPlayingPreferences) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(PATH, JSON.stringify(store, null, 2));
}

export function getPreferredEntity(username: string | null | undefined): string | null {
  const u = (username || '').trim();
  if (!u) return null;
  return loadNowPlayingPreferences().preferredEntities[u] || null;
}

export function setPreferredEntity(
  username: string,
  entityId: string | null
): NowPlayingPreferences {
  const u = username.trim();
  if (!u) throw new Error('username required');
  const store = loadNowPlayingPreferences();
  if (!entityId) delete store.preferredEntities[u];
  else store.preferredEntities[u] = entityId;
  save(store);
  bumpNpChromeRevision();
  return store;
}

/** Usernames that have pinned this entity as their preferred Now Playing device. */
export function usernamesPreferringEntity(entityId: string): string[] {
  const store = loadNowPlayingPreferences();
  return Object.entries(store.preferredEntities)
    .filter(([, id]) => id === entityId)
    .map(([user]) => user);
}
