import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MY_LIST_PATH } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';
import { publishLocalChange } from './dataSync.js';
import { createUpNextItem, type UpNextItem } from '../routes/upNext.js';
import { proxyMediaUrl } from './mediaUrl.js';

export type MyListItem = {
  id: string;
  type: 'movie' | 'tv';
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  tmdbId?: number | null;
  tvdbId?: number | null;
  priority: number;
  createdAt: string;
};

export type MyListUserStore = {
  items: MyListItem[];
};

export type MyListStore = {
  users: Record<string, MyListUserStore>;
};

export type MyListInput = {
  type: 'movie' | 'tv';
  title: string;
  year?: number | null;
  overview?: string;
  posterUrl?: string | null;
  tmdbId?: number | null;
  tvdbId?: number | null;
};

let pathOverride: string | null = null;

/** Test helper — point store at a temp file. */
export function __setMyListPathForTests(filePath: string | null): void {
  pathOverride = filePath;
}

function storePath(): string {
  return pathOverride || MY_LIST_PATH;
}

function emptyStore(): MyListStore {
  return { users: {} };
}

export function myListDedupeKey(item: {
  type: string;
  tmdbId?: number | null;
  title?: string;
  year?: number | null;
}): string {
  const type = item.type === 'tv' ? 'tv' : 'movie';
  if (item.tmdbId != null && Number.isFinite(Number(item.tmdbId))) {
    return `${type}:tmdb:${Number(item.tmdbId)}`;
  }
  const title = String(item.title || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const year =
    item.year != null && Number.isFinite(Number(item.year)) ? String(Number(item.year)) : '';
  return `${type}:title:${title}:${year}`;
}

export function normalizeMyListPriorities(items: MyListItem[]): MyListItem[] {
  const sorted = [...items].sort((a, b) => {
    const pa = typeof a.priority === 'number' ? a.priority : Number.MAX_SAFE_INTEGER;
    const pb = typeof b.priority === 'number' ? b.priority : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });
  return sorted.map((item, idx) => ({ ...item, priority: idx + 1 }));
}

export function findMyListDuplicate(
  items: MyListItem[],
  input: MyListInput
): MyListItem | undefined {
  const key = myListDedupeKey(input);
  return items.find((i) => myListDedupeKey(i) === key);
}

/** Pure: prepend a new item (or return existing duplicate). */
export function insertMyListItem(
  items: MyListItem[],
  input: MyListInput
): { items: MyListItem[]; item: MyListItem; duplicate: boolean } {
  const existing = findMyListDuplicate(items, input);
  if (existing) {
    return { items: normalizeMyListPriorities(items), item: existing, duplicate: true };
  }
  const item: MyListItem = {
    id: randomUUID(),
    type: input.type === 'tv' ? 'tv' : 'movie',
    title: String(input.title).trim(),
    year: input.year ?? null,
    overview: input.overview ? String(input.overview).trim() : '',
    posterUrl: input.posterUrl || null,
    tmdbId: input.tmdbId ?? null,
    tvdbId: input.tvdbId ?? null,
    priority: 0,
    createdAt: new Date().toISOString(),
  };
  return {
    items: normalizeMyListPriorities([item, ...items]),
    item: { ...item, priority: 1 },
    duplicate: false,
  };
}

export function reorderMyListItems(items: MyListItem[], orderedIds: string[]): MyListItem[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const next: MyListItem[] = [];
  for (const id of orderedIds) {
    const item = byId.get(id);
    if (item) {
      next.push(item);
      byId.delete(id);
    }
  }
  for (const item of items) {
    if (byId.has(item.id)) next.push(item);
  }
  // Preserve caller order — do not re-sort by stale priority.
  return next.map((item, idx) => ({ ...item, priority: idx + 1 }));
}

export function readMyListStore(): MyListStore {
  try {
    const filePath = storePath();
    if (!fs.existsSync(filePath)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as MyListStore;
    return {
      users: raw.users && typeof raw.users === 'object' ? raw.users : {},
    };
  } catch {
    return emptyStore();
  }
}

function writeMyListStore(store: MyListStore): void {
  const filePath = storePath();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(filePath, JSON.stringify(store, null, 2));
  if (!pathOverride) {
    try {
      publishLocalChange('my-list');
    } catch {
      /* sync may be unavailable in early boot / tests */
    }
  }
}

function userKey(username: string): string {
  return username.trim() || 'household';
}

function ensureUser(store: MyListStore, username: string): MyListUserStore {
  const key = userKey(username);
  if (!store.users[key]) store.users[key] = { items: [] };
  if (!Array.isArray(store.users[key].items)) store.users[key].items = [];
  return store.users[key];
}

export function listMyListItems(username: string): MyListItem[] {
  const store = readMyListStore();
  const user = ensureUser(store, username);
  return normalizeMyListPriorities(user.items).map((i) => ({
    ...i,
    posterUrl: proxyMediaUrl(i.posterUrl) || i.posterUrl || null,
  }));
}

export function getMyListItem(username: string, id: string): MyListItem | null {
  return listMyListItems(username).find((i) => i.id === id) || null;
}

export function addMyListItem(
  username: string,
  input: MyListInput
): { item: MyListItem; duplicate: boolean } {
  const store = readMyListStore();
  const user = ensureUser(store, username);
  const result = insertMyListItem(user.items, input);
  user.items = result.items;
  writeMyListStore(store);
  const saved = listMyListItems(username).find((i) => i.id === result.item.id)!;
  return { item: saved, duplicate: result.duplicate };
}

export function patchMyListItem(
  username: string,
  id: string,
  patch: { priority?: number }
): MyListItem | null {
  const store = readMyListStore();
  const user = ensureUser(store, username);
  const item = user.items.find((i) => i.id === id);
  if (!item) return null;
  if (typeof patch.priority === 'number' && Number.isFinite(patch.priority)) {
    const target = Math.max(1, Math.floor(patch.priority));
    const siblings = user.items.filter((i) => i.id !== id).sort((a, b) => a.priority - b.priority);
    const next = [...siblings];
    next.splice(Math.min(target - 1, next.length), 0, item);
    user.items = normalizeMyListPriorities(next);
  }
  writeMyListStore(store);
  return listMyListItems(username).find((i) => i.id === id) || null;
}

export function removeMyListItem(username: string, id: string): boolean {
  const store = readMyListStore();
  const user = ensureUser(store, username);
  const before = user.items.length;
  user.items = user.items.filter((i) => i.id !== id);
  if (user.items.length === before) return false;
  user.items = normalizeMyListPriorities(user.items);
  writeMyListStore(store);
  return true;
}

export function reorderMyList(username: string, orderedIds: string[]): MyListItem[] {
  const store = readMyListStore();
  const user = ensureUser(store, username);
  user.items = reorderMyListItems(user.items, orderedIds);
  writeMyListStore(store);
  return listMyListItems(username);
}

export function promoteMyListItem(
  username: string,
  id: string,
  createUpNext: (input: MyListInput) => UpNextItem = createUpNextItem
): { upNext: UpNextItem; removedId: string } | null {
  const item = getMyListItem(username, id);
  if (!item) return null;
  const upNext = createUpNext({
    type: item.type,
    title: item.title,
    year: item.year,
    overview: item.overview,
    posterUrl: item.posterUrl,
    tmdbId: item.tmdbId,
    tvdbId: item.tvdbId,
  });
  removeMyListItem(username, id);
  return { upNext, removedId: id };
}
