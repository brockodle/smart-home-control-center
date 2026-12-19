import { jellyfinSectionFromPath } from '../lib/mediaRoutes';

export type Session = {
  Id: string;
  DeviceName?: string;
  Client?: string;
  NowPlayingItem?: { Name?: string; SeriesName?: string; Id?: string };
  PlayState?: { IsPaused?: boolean; PositionTicks?: number; VolumeLevel?: number };
};

export type Item = {
  Id: string;
  Name?: string;
  SeriesName?: string;
  Type?: string;
  ProductionYear?: number;
  ImageTags?: Record<string, string>;
  IndexNumber?: number;
  ChildCount?: number;
  RecursiveItemCount?: number;
};

export type ItemList = {
  Items?: Item[];
  TotalRecordCount?: number;
  ArtistIds?: string[];
  ArtistName?: string;
};

export type MusicNavState = {
  artistName?: string;
  albumName?: string;
  letter?: string;
  /** Optional album count hint from the artist row (ChildCount / RecursiveItemCount). */
  albumCountHint?: number;
};

export type MusicBrowse =
  | { level: 'artists'; letter: string }
  | { level: 'albums'; artistId: string; artistName: string; letter: string; albumCountHint?: number }
  | {
      level: 'tracks';
      artistId: string;
      albumId: string;
      artistName: string;
      albumName: string;
      letter: string;
    };

export const JELLYFIN_PAGE = {
  movies: 20,
  tvshows: 20,
  music: 24,
} as const;

export const MUSIC_LETTERS = [
  '#',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
] as const;

export function normalizeMusicLetter(raw: string | null | undefined): string {
  const v = (raw || 'A').toUpperCase();
  if (v === '#') return '#';
  if (/^[A-Z]$/.test(v)) return v;
  return 'A';
}

export function musicBrowseFromLocation(
  pathname: string,
  search: string,
  state: unknown
): MusicBrowse | null {
  if (jellyfinSectionFromPath(pathname) !== 'music') return null;
  const nav = (state && typeof state === 'object' ? state : {}) as MusicNavState;
  const letter = normalizeMusicLetter(
    nav.letter || new URLSearchParams(search).get('letter')
  );
  const rest = pathname.replace(/^\/media\/jellyfin\/music\/?/, '');
  const parts = rest.split('/').filter(Boolean);
  if (parts[0] === 'artist' && parts[1]) {
    const artistId = decodeURIComponent(parts[1]);
    const artistName = (nav.artistName || '').trim() || 'Artist';
    if (parts[2] === 'album' && parts[3]) {
      return {
        level: 'tracks',
        artistId,
        albumId: decodeURIComponent(parts[3]),
        artistName,
        albumName: (nav.albumName || '').trim() || 'Album',
        letter,
      };
    }
    return {
      level: 'albums',
      artistId,
      artistName,
      letter,
      albumCountHint:
        typeof nav.albumCountHint === 'number' && nav.albumCountHint > 0
          ? nav.albumCountHint
          : undefined,
    };
  }
  return { level: 'artists', letter };
}

export function normalizeArtistName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function artistHasImage(item: Item): boolean {
  return Boolean(item.ImageTags?.Primary);
}

export function sortAlbumsByYearName(items: Item[]): Item[] {
  return [...items].sort((a, b) => {
    const ya = typeof a.ProductionYear === 'number' ? a.ProductionYear : 0;
    const yb = typeof b.ProductionYear === 'number' ? b.ProductionYear : 0;
    if (ya !== yb) return ya - yb;
    return String(a.Name || '').localeCompare(String(b.Name || ''), undefined, {
      sensitivity: 'base',
    });
  });
}

/** Collapse duplicate MusicArtist rows that share the same display name. */
export function dedupeArtistsByName(items: Item[]): Item[] {
  const map = new Map<string, Item>();
  for (const item of items) {
    const key = normalizeArtistName(item.Name || '');
    if (!key) {
      map.set(`id:${item.Id}`, item);
      continue;
    }
    const prev = map.get(key);
    if (!prev) {
      map.set(key, item);
      continue;
    }
    if (!artistHasImage(prev) && artistHasImage(item)) {
      map.set(key, item);
    }
  }
  return [...map.values()];
}

export function trackLabel(item: Item): string {
  const name = item.Name || 'Untitled';
  if (typeof item.IndexNumber === 'number' && item.IndexNumber > 0) {
    return `${item.IndexNumber}. ${name}`;
  }
  return name;
}
