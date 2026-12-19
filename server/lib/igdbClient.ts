const TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const IGDB_BASE = 'https://api.igdb.com/v4';

/** IGDB allows 4 requests/second; default ~3.5/s to stay under the cap. */
const DEFAULT_MIN_REQUEST_INTERVAL_MS = 280;
const MAX_429_RETRIES = 5;

let cachedToken: { value: string; expiresAtMs: number } | null = null;
let igdbRequestChain: Promise<void> = Promise.resolve();
let lastIgdbRequestAt = 0;

export function igdbConfigured(): boolean {
  return Boolean(clientId() && clientSecret());
}

function clientId(): string {
  return (process.env.IGDB_CLIENT_ID || process.env.TWITCH_CLIENT_ID || '').trim();
}

function clientSecret(): string {
  return (process.env.IGDB_CLIENT_SECRET || process.env.TWITCH_CLIENT_SECRET || '').trim();
}

function igdbMinRequestIntervalMs(): number {
  const raw = Number(process.env.IGDB_MIN_REQUEST_INTERVAL_MS ?? '');
  if (Number.isFinite(raw) && raw >= 100) return raw;
  return DEFAULT_MIN_REQUEST_INTERVAL_MS;
}

async function waitForIgdbSlot(): Promise<void> {
  const run = igdbRequestChain.then(async () => {
    const minGap = igdbMinRequestIntervalMs();
    const now = Date.now();
    const wait = Math.max(0, lastIgdbRequestAt + minGap - now);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    lastIgdbRequestAt = Date.now();
  });
  igdbRequestChain = run.then(
    () => undefined,
    () => undefined
  );
  await run;
}

function parseRetryAfterMs(headers: Headers): number | null {
  const raw = headers.get('Retry-After')?.trim();
  if (!raw) return null;
  const asNum = Number(raw);
  if (Number.isFinite(asNum) && asNum > 0) {
    return asNum < 1000 ? asNum * 1000 : asNum;
  }
  const asDate = Date.parse(raw);
  if (!Number.isNaN(asDate)) {
    return Math.max(0, asDate - Date.now());
  }
  return null;
}

async function fetchAccessToken(): Promise<string> {
  const id = clientId();
  const secret = clientSecret();
  if (!id || !secret) {
    throw new Error('Set IGDB_CLIENT_ID and IGDB_CLIENT_SECRET in .env');
  }
  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs > now + 60_000) {
    return cachedToken.value;
  }
  const url = `${TOKEN_URL}?client_id=${encodeURIComponent(id)}&client_secret=${encodeURIComponent(secret)}&grant_type=client_credentials`;
  const r = await fetch(url, { method: 'POST' });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`IGDB token failed ${r.status}: ${t.slice(0, 200)}`);
  }
  const j = (await r.json()) as { access_token?: string; expires_in?: number };
  const token = j.access_token?.trim();
  if (!token) throw new Error('IGDB token response missing access_token');
  const expiresIn = typeof j.expires_in === 'number' ? j.expires_in : 3600;
  cachedToken = { value: token, expiresAtMs: now + expiresIn * 1000 };
  return token;
}

async function igdbPostOnce<T>(
  endpoint: string,
  body: string
): Promise<
  { ok: true; data: T[] } | { ok: false; status: number; text: string; headers: Headers }
> {
  const token = await fetchAccessToken();
  const r = await fetch(`${IGDB_BASE}/${endpoint.replace(/^\//, '')}`, {
    method: 'POST',
    headers: {
      'Client-ID': clientId(),
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': 'text/plain',
    },
    body,
  });
  if (!r.ok) {
    const t = await r.text();
    return { ok: false, status: r.status, text: t, headers: r.headers };
  }
  const j = (await r.json()) as unknown;
  return { ok: true, data: Array.isArray(j) ? (j as T[]) : [] };
}

export async function igdbPost<T = unknown>(endpoint: string, body: string): Promise<T[]> {
  for (let attempt = 0; attempt < MAX_429_RETRIES; attempt++) {
    await waitForIgdbSlot();
    const result = await igdbPostOnce<T>(endpoint, body);
    if (result.ok) return result.data;
    if (result.status === 429 && attempt < MAX_429_RETRIES - 1) {
      const retryAfter = parseRetryAfterMs(result.headers);
      const backoff = retryAfter ?? Math.min(12_000, 1000 * 2 ** attempt);
      console.warn(`[gamebase] IGDB ${endpoint} rate limited (429); retry in ${backoff}ms`);
      await new Promise((r) => setTimeout(r, backoff));
      continue;
    }
    throw new Error(`IGDB ${endpoint} ${result.status}: ${result.text.slice(0, 300)}`);
  }
  throw new Error(`IGDB ${endpoint} rate limited after ${MAX_429_RETRIES} retries`);
}

export function igdbImageUrl(imageId: string, size: string): string {
  return `https://images.igdb.com/igdb/image/upload/t_${size}/${imageId}.jpg`;
}

export function formatIgdbReleaseDate(unixSec?: number): string | null {
  if (!unixSec || !Number.isFinite(unixSec)) return null;
  try {
    return new Date(unixSec * 1000).toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

export type IgdbNamed = { id?: number; name?: string };
export type IgdbCover = { image_id?: string };
export type IgdbGame = {
  id?: number;
  name?: string;
  summary?: string;
  first_release_date?: number;
  genres?: IgdbNamed[];
  platforms?: IgdbNamed[];
  cover?: IgdbCover;
};

export type IgdbGameSearchHit = {
  igdbId: number;
  title: string;
  year: number | null;
  overview: string;
  coverUrl: string | null;
  platforms: string[];
  genres: string[];
  releaseDate: string | null;
};

function namesOf(list?: IgdbNamed[]): string[] {
  return (list ?? []).map((x) => x.name?.trim()).filter((n): n is string => Boolean(n));
}

function yearFromUnix(unixSec?: number): number | null {
  if (!unixSec || !Number.isFinite(unixSec)) return null;
  return new Date(unixSec * 1000).getUTCFullYear();
}

export async function searchIgdbGames(query: string, limit = 16): Promise<IgdbGameSearchHit[]> {
  const q = query.trim().replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  if (!q || !igdbConfigured()) return [];
  const cap = Math.min(Math.max(1, limit), 25);
  const games = await igdbPost<IgdbGame>(
    'games',
    `search "${q}"; fields name, summary, first_release_date, cover.image_id, platforms.name, genres.name; limit ${cap};`
  );
  const out: IgdbGameSearchHit[] = [];
  for (const game of games) {
    const id = game.id;
    if (id == null || !Number.isFinite(Number(id))) continue;
    const coverId = game.cover?.image_id;
    out.push({
      igdbId: Math.floor(Number(id)),
      title: game.name?.trim() || `Game ${id}`,
      year: yearFromUnix(game.first_release_date),
      overview: game.summary?.trim() || '',
      coverUrl: coverId ? igdbImageUrl(coverId, 'cover_big') : null,
      platforms: namesOf(game.platforms),
      genres: namesOf(game.genres),
      releaseDate: formatIgdbReleaseDate(game.first_release_date),
    });
  }
  return out;
}

export async function fetchIgdbGameById(gameId: number): Promise<IgdbGameSearchHit | null> {
  const id = Math.floor(gameId);
  if (!Number.isFinite(id) || id <= 0 || !igdbConfigured()) return null;
  const games = await igdbPost<IgdbGame>(
    'games',
    `fields name, summary, first_release_date, cover.image_id, platforms.name, genres.name; where id = ${id};`
  );
  const game = games[0];
  if (!game?.id) return null;
  const coverId = game.cover?.image_id;
  return {
    igdbId: Math.floor(Number(game.id)),
    title: game.name?.trim() || `Game ${game.id}`,
    year: yearFromUnix(game.first_release_date),
    overview: game.summary?.trim() || '',
    coverUrl: coverId ? igdbImageUrl(coverId, 'cover_big') : null,
    platforms: namesOf(game.platforms),
    genres: namesOf(game.genres),
    releaseDate: formatIgdbReleaseDate(game.first_release_date),
  };
}

/** Reset token cache (tests). */
export function igdbResetTokenCacheForTests(): void {
  cachedToken = null;
}

/** Reset request pacing (tests). */
export function igdbResetRateLimiterForTests(): void {
  igdbRequestChain = Promise.resolve();
  lastIgdbRequestAt = 0;
}
