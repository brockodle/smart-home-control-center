/**
 * Jellyfin often creates multiple MusicArtist / MusicAlbum rows for one person
 * or release; children hang off different IDs. Slight name matching gathers
 * siblings and merges albums / tracks.
 */

export function normalizeMusicPersonName(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^the\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = i - 1;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cur = row[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + cost);
      prev = cur;
    }
  }
  return row[b.length]!;
}

/** Slight fuzzy match: exact normalized, compact equal, or ≤2 edits on longer names. */
export function artistNamesMatch(a: string, b: string): boolean {
  const na = normalizeMusicPersonName(a);
  const nb = normalizeMusicPersonName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;

  const ca = na.replace(/\s/g, '');
  const cb = nb.replace(/\s/g, '');
  if (ca === cb) return true;

  const minLen = Math.min(ca.length, cb.length);
  if (minLen < 5) return false;
  if (Math.abs(ca.length - cb.length) > 2) return false;
  return levenshtein(ca, cb) <= 2;
}

/** Album titles — same slight fuzzy rules as artist names. */
export function albumTitlesMatch(a: string, b: string): boolean {
  return artistNamesMatch(a, b);
}

export function albumYearsCompatible(a?: number | null, b?: number | null): boolean {
  const ya = typeof a === 'number' && a > 0 ? a : 0;
  const yb = typeof b === 'number' && b > 0 ? b : 0;
  if (!ya || !yb) return true;
  return ya === yb;
}

export function albumDedupeKey(item: {
  Name?: string;
  ProductionYear?: number;
  Id?: string;
}): string {
  const name = normalizeMusicPersonName(item.Name || '');
  if (!name) return `id:${item.Id || ''}`;
  const year =
    typeof item.ProductionYear === 'number' && item.ProductionYear > 0
      ? String(item.ProductionYear)
      : '';
  return `${name}|${year}`;
}

function albumChildScore(item: {
  ChildCount?: number;
  RecursiveItemCount?: number;
}): number {
  const child = typeof item.ChildCount === 'number' ? item.ChildCount : 0;
  const recursive =
    typeof item.RecursiveItemCount === 'number' ? item.RecursiveItemCount : 0;
  return Math.max(child, recursive);
}

function albumHasImage(item: { ImageTags?: Record<string, string> }): boolean {
  return Boolean(item.ImageTags && Object.keys(item.ImageTags).length > 0);
}

function pickPreferredAlbum<
  T extends {
    Id: string;
    Name?: string;
    ProductionYear?: number;
    ImageTags?: Record<string, string>;
    ChildCount?: number;
    RecursiveItemCount?: number;
  },
>(a: T, b: T): T {
  const scoreDiff = albumChildScore(b) - albumChildScore(a);
  if (scoreDiff > 0) return b;
  if (scoreDiff < 0) return a;
  if (!albumHasImage(a) && albumHasImage(b)) return b;
  if (albumHasImage(a) && !albumHasImage(b)) return a;
  return a;
}

/**
 * Collapse duplicate MusicAlbum rows. Same title + compatible year (missing year
 * allowed). Prefer the release with more children, then artwork.
 */
export function dedupeAlbumsByNameYear<
  T extends {
    Id: string;
    Name?: string;
    ProductionYear?: number;
    ImageTags?: Record<string, string>;
    ChildCount?: number;
    RecursiveItemCount?: number;
  },
>(items: T[]): T[] {
  const groups: T[][] = [];
  for (const item of items) {
    const name = normalizeMusicPersonName(item.Name || '');
    if (!name) {
      groups.push([item]);
      continue;
    }
    let placed = false;
    for (const group of groups) {
      const head = group[0]!;
      if (!albumTitlesMatch(head.Name || '', item.Name || '')) continue;
      if (!albumYearsCompatible(head.ProductionYear, item.ProductionYear)) continue;
      group.push(item);
      placed = true;
      break;
    }
    if (!placed) groups.push([item]);
  }
  return groups.map((group) => group.reduce((best, cur) => pickPreferredAlbum(best, cur)));
}

export function trackDedupeKey(item: {
  Id?: string;
  Name?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
}): string {
  const name = normalizeMusicPersonName(item.Name || '');
  if (!name) return `id:${item.Id || ''}`;
  const disc =
    typeof item.ParentIndexNumber === 'number' && item.ParentIndexNumber > 0
      ? item.ParentIndexNumber
      : 1;
  const idx =
    typeof item.IndexNumber === 'number' && item.IndexNumber > 0 ? item.IndexNumber : 0;
  return `${disc}|${idx}|${name}`;
}

export function dedupeTracksByIndexName<
  T extends {
    Id: string;
    Name?: string;
    IndexNumber?: number;
    ParentIndexNumber?: number;
    RunTimeTicks?: number;
  },
>(items: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = trackDedupeKey(item);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, item);
      continue;
    }
    const prevTicks = typeof prev.RunTimeTicks === 'number' ? prev.RunTimeTicks : 0;
    const nextTicks = typeof item.RunTimeTicks === 'number' ? item.RunTimeTicks : 0;
    if (nextTicks > prevTicks) map.set(key, item);
  }
  return [...map.values()];
}

export function sortTracks<
  T extends {
    Name?: string;
    IndexNumber?: number;
    ParentIndexNumber?: number;
  },
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const da =
      typeof a.ParentIndexNumber === 'number' && a.ParentIndexNumber > 0
        ? a.ParentIndexNumber
        : 1;
    const db =
      typeof b.ParentIndexNumber === 'number' && b.ParentIndexNumber > 0
        ? b.ParentIndexNumber
        : 1;
    if (da !== db) return da - db;
    const ia = typeof a.IndexNumber === 'number' ? a.IndexNumber : 0;
    const ib = typeof b.IndexNumber === 'number' ? b.IndexNumber : 0;
    if (ia !== ib) return ia - ib;
    return String(a.Name || '').localeCompare(String(b.Name || ''), undefined, {
      sensitivity: 'base',
    });
  });
}
