import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { parseAudibleAsin } from './audnexusClient.js';

const STORE_PATH = `${DATA_DIR}/audible-progress.json`;

export type AudibleProgressEntry = {
  asin: string;
  title: string;
  author: string;
  coverUrl?: string | null;
  currentTimeSec: number;
  durationSec?: number | null;
  sourceEntityId?: string | null;
  updatedAt: string;
  appliedToAbsAt?: string | null;
};

export type AudibleProgressStore = {
  byAsin: Record<string, AudibleProgressEntry>;
  /** User-removed Continue-from-Audible rows (wrong book / not wanted). */
  dismissedAsins?: Record<string, { at: string; title?: string }>;
};

function emptyStore(): AudibleProgressStore {
  return { byAsin: {}, dismissedAsins: {} };
}

export function readAudibleProgressStore(): AudibleProgressStore {
  try {
    if (!fs.existsSync(STORE_PATH)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) as AudibleProgressStore;
    return {
      byAsin: raw.byAsin && typeof raw.byAsin === 'object' ? raw.byAsin : {},
      dismissedAsins:
        raw.dismissedAsins && typeof raw.dismissedAsins === 'object' ? raw.dismissedAsins : {},
    };
  } catch {
    return emptyStore();
  }
}

function writeStore(store: AudibleProgressStore): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(STORE_PATH, JSON.stringify(store, null, 2));
}

export function isAudibleProgressDismissed(asin: string): boolean {
  const id = parseAudibleAsin(asin);
  if (!id) return false;
  return Boolean(readAudibleProgressStore().dismissedAsins?.[id]);
}

export function listAudibleProgress(): AudibleProgressEntry[] {
  const store = readAudibleProgressStore();
  const dismissed = store.dismissedAsins || {};
  return Object.values(store.byAsin)
    .filter((e) => e?.asin && e.currentTimeSec > 0 && !dismissed[e.asin.toUpperCase()])
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export function getAudibleProgress(asin: string): AudibleProgressEntry | null {
  const id = parseAudibleAsin(asin);
  if (!id) return null;
  return readAudibleProgressStore().byAsin[id] || null;
}

export function upsertAudibleProgress(input: {
  asin: string;
  title?: string | null;
  author?: string | null;
  coverUrl?: string | null;
  currentTimeSec: number;
  durationSec?: number | null;
  sourceEntityId?: string | null;
}): AudibleProgressEntry | null {
  const asin = parseAudibleAsin(input.asin);
  if (!asin) return null;
  const currentTimeSec = Math.max(0, Number(input.currentTimeSec) || 0);
  if (currentTimeSec <= 0) return null;

  const store = readAudibleProgressStore();
  const prev = store.byAsin[asin];
  const entry: AudibleProgressEntry = {
    asin,
    title: String(input.title || prev?.title || asin).trim() || asin,
    author: String(input.author || prev?.author || '').trim(),
    coverUrl: input.coverUrl ?? prev?.coverUrl ?? null,
    currentTimeSec,
    durationSec:
      typeof input.durationSec === 'number' && input.durationSec > 0
        ? input.durationSec
        : prev?.durationSec ?? null,
    sourceEntityId: input.sourceEntityId ?? prev?.sourceEntityId ?? null,
    updatedAt: new Date().toISOString(),
    appliedToAbsAt: prev?.appliedToAbsAt ?? null,
  };
  store.byAsin[asin] = entry;
  writeStore(store);
  return entry;
}

export function markAudibleProgressApplied(asin: string): AudibleProgressEntry | null {
  const id = parseAudibleAsin(asin);
  if (!id) return null;
  const store = readAudibleProgressStore();
  const entry = store.byAsin[id];
  if (!entry) return null;
  entry.appliedToAbsAt = new Date().toISOString();
  store.byAsin[id] = entry;
  if (store.dismissedAsins?.[id]) {
    delete store.dismissedAsins[id];
  }
  writeStore(store);
  return entry;
}

export function clearAudibleProgress(asin: string): boolean {
  const id = parseAudibleAsin(asin);
  if (!id) return false;
  const store = readAudibleProgressStore();
  if (!store.byAsin[id]) return false;
  delete store.byAsin[id];
  writeStore(store);
  return true;
}

/** Hide from Continue-from-Audible (keeps stored progress for apply-on-liberate). */
export function dismissAudibleProgress(
  asin: string,
  title?: string | null
): boolean {
  const id = parseAudibleAsin(asin);
  if (!id) return false;
  const store = readAudibleProgressStore();
  if (!store.dismissedAsins) store.dismissedAsins = {};
  store.dismissedAsins[id] = {
    at: new Date().toISOString(),
    title: title || store.byAsin[id]?.title || undefined,
  };
  writeStore(store);
  return true;
}

/** Undo dismiss (e.g. after user re-Corrects the same ASIN). */
export function undismissAudibleProgress(asin: string): boolean {
  const id = parseAudibleAsin(asin);
  if (!id) return false;
  const store = readAudibleProgressStore();
  if (!store.dismissedAsins?.[id]) return false;
  delete store.dismissedAsins[id];
  writeStore(store);
  return true;
}
