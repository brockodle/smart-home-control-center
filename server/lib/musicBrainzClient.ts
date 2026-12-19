/**
 * MusicBrainz + Cover Art Archive for Now Playing music enrichment.
 * No API key; requires a descriptive User-Agent and ~1 req/sec.
 */

export type MusicBrainzReleaseGroupDto = {
  /** MusicBrainz release-group MBID. */
  id: string;
  title: string;
  artist: string | null;
  year: string | null;
  primaryType: string | null;
  overview: string | null;
  posterUrl: string | null;
};

const MB_UA =
  'RpiControlCenter/1.0 (homelab now-playing; https://github.com/local/rpi_control_center)';

let lastMbAt = 0;

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function titleSimilarity(query: string, candidate: string): number {
  const q = normalizeTitle(query);
  const c = normalizeTitle(candidate);
  if (!q || !c) return 0;
  if (q === c) return 100;
  const qTokens = q.split(' ').filter(Boolean);
  const cTokens = c.split(' ').filter(Boolean);
  if (!qTokens.length || !cTokens.length) return 0;
  const qSet = new Set(qTokens);
  const cSet = new Set(cTokens);
  let overlap = 0;
  for (const t of qSet) {
    if (cSet.has(t)) overlap += 1;
  }
  if (overlap === 0) return 0;
  const recall = overlap / qSet.size;
  const precision = overlap / cSet.size;
  const f1 = (2 * recall * precision) / (recall + precision);
  return Math.max(0, Math.min(100, Math.round(f1 * 100)));
}

async function mbFetch(url: string): Promise<Response> {
  const wait = Math.max(0, 1100 - (Date.now() - lastMbAt));
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastMbAt = Date.now();
  return fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': MB_UA,
    },
  });
}

/** Detect music casts (Jellyfin audio / HA music) — not audiobooks. */
export function isMusicCast(opts: {
  appName?: string | null;
  contentType?: string | null;
  mediaContentId?: string | null;
}): boolean {
  const ct = (opts.contentType || '').toLowerCase().trim();
  const id = (opts.mediaContentId || '').toLowerCase();
  const app = (opts.appName || '').toLowerCase();
  // Audiobook apps often report content_type=music — caller should check audiobook first.
  if (
    app.includes('audible') ||
    app.includes('audiobook') ||
    ct.includes('audiobook') ||
    id.includes('audible')
  ) {
    return false;
  }
  if (ct === 'music' || ct === 'audio' || ct.includes('audio/')) return true;
  // Our Jellyfin → HA cast streams look like …/Audio/{id}/universal?…
  if (id.includes('/audio/')) return true;
  if (id.includes('jellyfin') && (id.includes('audio') || id.includes('stream'))) return true;
  return false;
}

export function buildMusicSearchQuery(opts: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
}): string {
  const album = (opts.album || '').trim();
  const artist = (opts.artist || '').trim();
  const title = (opts.title || '').trim();
  if (album) return [album, artist].filter(Boolean).join(' ').trim();
  if (title && artist) return `${title} ${artist}`.trim();
  return title || artist || '';
}

function coverUrlForReleaseGroup(mbid: string): string {
  return `https://coverartarchive.org/release-group/${encodeURIComponent(mbid)}/front-250`;
}

function artistFromCredit(artistCredit: unknown): string | null {
  if (!Array.isArray(artistCredit) || !artistCredit.length) return null;
  const parts: string[] = [];
  for (const c of artistCredit) {
    if (!c || typeof c !== 'object') continue;
    const name = String((c as { name?: string; artist?: { name?: string } }).name ||
      (c as { artist?: { name?: string } }).artist?.name ||
      '').trim();
    const join = String((c as { joinphrase?: string }).joinphrase || '');
    if (name) parts.push(name + join);
  }
  const s = parts.join('').trim();
  return s || null;
}

export async function searchMusicBrainzReleaseGroups(
  query: string,
  maxResults = 8
): Promise<MusicBrainzReleaseGroupDto[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    const u = new URL('https://musicbrainz.org/ws/2/release-group');
    u.searchParams.set('query', q);
    u.searchParams.set('fmt', 'json');
    u.searchParams.set('limit', String(Math.min(Math.max(maxResults, 1), 16)));
    const res = await mbFetch(u.toString());
    if (!res.ok) return [];
    const data = (await res.json()) as {
      'release-groups'?: Array<{
        id?: string;
        title?: string;
        'primary-type'?: string;
        'first-release-date'?: string;
        'artist-credit'?: unknown;
        disambiguation?: string;
      }>;
    };
    const groups = Array.isArray(data['release-groups']) ? data['release-groups'] : [];
    const out: MusicBrainzReleaseGroupDto[] = [];
    for (const g of groups) {
      const id = String(g.id || '').trim();
      const title = String(g.title || '').trim();
      if (!id || !title) continue;
      out.push({
        id,
        title,
        artist: artistFromCredit(g['artist-credit']),
        year: (g['first-release-date'] || '').slice(0, 4) || null,
        primaryType: g['primary-type'] || null,
        overview: g.disambiguation || null,
        posterUrl: coverUrlForReleaseGroup(id),
      });
      if (out.length >= maxResults) break;
    }
    return out;
  } catch {
    return [];
  }
}

export async function getMusicBrainzReleaseGroup(
  mbid: string
): Promise<MusicBrainzReleaseGroupDto | null> {
  const id = mbid.trim();
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  try {
    const u = new URL(`https://musicbrainz.org/ws/2/release-group/${encodeURIComponent(id)}`);
    u.searchParams.set('fmt', 'json');
    u.searchParams.set('inc', 'artist-credits');
    const res = await mbFetch(u.toString());
    if (!res.ok) return null;
    const g = (await res.json()) as {
      id?: string;
      title?: string;
      'primary-type'?: string;
      'first-release-date'?: string;
      'artist-credit'?: unknown;
      disambiguation?: string;
    };
    const gid = String(g.id || id).trim();
    const title = String(g.title || '').trim();
    if (!title) return null;
    return {
      id: gid,
      title,
      artist: artistFromCredit(g['artist-credit']),
      year: (g['first-release-date'] || '').slice(0, 4) || null,
      primaryType: g['primary-type'] || null,
      overview: g.disambiguation || null,
      posterUrl: coverUrlForReleaseGroup(gid),
    };
  } catch {
    return null;
  }
}

/** Best release-group when album/artist cast is unambiguous enough. */
export async function matchMusicBrainzReleaseGroup(opts: {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
}): Promise<{ hit: MusicBrainzReleaseGroupDto; score: number } | null> {
  const album = (opts.album || '').trim();
  const artist = (opts.artist || '').trim();
  const title = (opts.title || '').trim();
  const queryAlbum = album || title;
  if (!queryAlbum) return null;

  // Lucene-ish query when we have both sides; else free text.
  const lucene =
    artist
      ? `releasegroup:"${queryAlbum.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`
      : `releasegroup:"${queryAlbum.replace(/"/g, '')}"`;
  let hits = await searchMusicBrainzReleaseGroups(lucene, 8);
  if (!hits.length) {
    hits = await searchMusicBrainzReleaseGroups(
      buildMusicSearchQuery({ title, artist, album }),
      8
    );
  }
  if (!hits.length) return null;

  let best: MusicBrainzReleaseGroupDto | null = null;
  let bestScore = 0;
  for (const h of hits) {
    let score = titleSimilarity(queryAlbum, h.title);
    if (artist && h.artist) {
      const as = titleSimilarity(artist, h.artist);
      if (as >= 70) score = Math.min(100, score + 8);
      else if (as < 40) score -= 25;
    }
    if (score > bestScore) {
      bestScore = score;
      best = h;
    }
  }
  if (!best || bestScore < 90) return null;
  return { hit: best, score: bestScore };
}
