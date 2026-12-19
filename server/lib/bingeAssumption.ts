import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';

const PATH = `${DATA_DIR}/binge-assumption.json`;
const DISMISS_PATH = `${DATA_DIR}/binge-assumption-dismissals.json`;

/** How long the “is this the next episode?” banner stays relevant. */
export const BINGE_ASSUME_TTL_MS = 3 * 60 * 1000;

/** After “No”, suppress the same suggestion for this presence session. */
export const BINGE_DISMISS_TTL_MS = 6 * 60 * 60 * 1000;

export type BingeAssumptionKind = 'gap' | 'near_end';

export type BingeAssumption = {
  at: string;
  expiresAt: string;
  entityId: string;
  seriesKey: string;
  seriesTitle: string;
  appName?: string | null;
  seasonNumber: number;
  episodeNumber: number;
  upNextItemId?: string | null;
  /** Native app presence generation when the suggestion was made. */
  presenceGeneration?: number | null;
  tmdbId?: number | null;
  /** Cast attrs at suggest time — used to write override on confirm. */
  castTitle?: string | null;
  castSeriesTitle?: string | null;
  castContentType?: string | null;
  kind?: BingeAssumptionKind;
};

type BingeDismissal = {
  at: string;
  expiresAt: string;
  entityId: string;
  seriesKey: string;
  seasonNumber: number;
  episodeNumber: number;
  presenceGeneration?: number | null;
};

function dismissKey(d: {
  entityId: string;
  seriesKey: string;
  seasonNumber: number;
  episodeNumber: number;
  presenceGeneration?: number | null;
}): string {
  return [
    d.entityId,
    d.seriesKey,
    d.seasonNumber,
    d.episodeNumber,
    d.presenceGeneration ?? '',
  ].join('|');
}

function loadDismissals(): BingeDismissal[] {
  try {
    if (!fs.existsSync(DISMISS_PATH)) return [];
    const raw = JSON.parse(fs.readFileSync(DISMISS_PATH, 'utf8')) as {
      items?: BingeDismissal[];
    };
    const now = Date.now();
    return (raw.items || []).filter((d) => Date.parse(d.expiresAt) > now);
  } catch {
    return [];
  }
}

function saveDismissals(items: BingeDismissal[]): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(DISMISS_PATH, JSON.stringify({ items }, null, 2));
}

export function isBingeSuggestionDismissed(input: {
  entityId: string;
  seriesKey: string;
  seasonNumber: number;
  episodeNumber: number;
  presenceGeneration?: number | null;
}): boolean {
  const key = dismissKey(input);
  return loadDismissals().some((d) => dismissKey(d) === key);
}

/** Remember a “No” so sync does not recreate the same banner a few seconds later. */
export function recordBingeDismissal(assumption: BingeAssumption): void {
  const next: BingeDismissal = {
    at: new Date().toISOString(),
    expiresAt: new Date(Date.now() + BINGE_DISMISS_TTL_MS).toISOString(),
    entityId: assumption.entityId,
    seriesKey: assumption.seriesKey,
    seasonNumber: assumption.seasonNumber,
    episodeNumber: assumption.episodeNumber,
    presenceGeneration: assumption.presenceGeneration ?? null,
  };
  const key = dismissKey(next);
  const items = loadDismissals().filter((d) => dismissKey(d) !== key);
  items.push(next);
  saveDismissals(items);
}

export function clearBingeDismissalsForEntity(entityId: string): void {
  const prev = loadDismissals();
  const items = prev.filter((d) => d.entityId !== entityId);
  if (items.length === prev.length) return;
  saveDismissals(items);
}

export function loadBingeAssumption(): BingeAssumption | null {
  try {
    if (!fs.existsSync(PATH)) return null;
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as BingeAssumption;
    if (!raw?.at || !raw?.seriesKey || !(raw.seasonNumber > 0 && raw.episodeNumber > 0)) {
      return null;
    }
    if (Date.parse(raw.expiresAt) <= Date.now()) {
      clearBingeAssumption();
      return null;
    }
    if (
      isBingeSuggestionDismissed({
        entityId: raw.entityId,
        seriesKey: raw.seriesKey,
        seasonNumber: raw.seasonNumber,
        episodeNumber: raw.episodeNumber,
        presenceGeneration: raw.presenceGeneration,
      })
    ) {
      clearBingeAssumption();
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

export function clearBingeAssumption(): void {
  try {
    if (fs.existsSync(PATH)) fs.unlinkSync(PATH);
  } catch {
    /* ignore */
  }
}

export function setBingeAssumption(input: {
  entityId: string;
  seriesKey: string;
  seriesTitle: string;
  appName?: string | null;
  seasonNumber: number;
  episodeNumber: number;
  upNextItemId?: string | null;
  presenceGeneration?: number | null;
  tmdbId?: number | null;
  castTitle?: string | null;
  castSeriesTitle?: string | null;
  castContentType?: string | null;
  kind?: BingeAssumptionKind;
}): BingeAssumption | null {
  if (
    isBingeSuggestionDismissed({
      entityId: input.entityId,
      seriesKey: input.seriesKey,
      seasonNumber: input.seasonNumber,
      episodeNumber: input.episodeNumber,
      presenceGeneration: input.presenceGeneration,
    })
  ) {
    return null;
  }
  const at = new Date().toISOString();
  const assumption: BingeAssumption = {
    at,
    expiresAt: new Date(Date.now() + BINGE_ASSUME_TTL_MS).toISOString(),
    entityId: input.entityId,
    seriesKey: input.seriesKey,
    seriesTitle: input.seriesTitle,
    appName: input.appName || null,
    seasonNumber: input.seasonNumber,
    episodeNumber: input.episodeNumber,
    upNextItemId: input.upNextItemId || null,
    presenceGeneration: input.presenceGeneration ?? null,
    tmdbId: input.tmdbId ?? null,
    castTitle: input.castTitle ?? null,
    castSeriesTitle: input.castSeriesTitle ?? null,
    castContentType: input.castContentType ?? null,
    kind: input.kind || 'gap',
  };
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteFile(PATH, JSON.stringify(assumption, null, 2));
  return assumption;
}
