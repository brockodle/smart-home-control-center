/** Compact brand marks for watch providers (prefer over TMDB/JustWatch app icons). */

export type ProviderGlyph =
  | { kind: 'paths'; color: string; paths: string[] }
  | { kind: 'mark'; color: string; text: string; textScale?: number };

const GLYPHS: Record<string, ProviderGlyph> = {
  // Netflix "N" (Simple Icons) — three vertical ribbons, not an M
  netflix: {
    kind: 'paths',
    color: '#E50914',
    paths: [
      'M5.398 0v.048c3.328 1.908 4.92 4.038 5.656 7.896l.012.072c.54 2.904.54 5.532 0 8.436l-.012.072c-.736 3.858-2.328 5.988-5.656 7.896V24h13.204V0H5.398zm13.204.048H24V24h-5.398V.048zM0 .048h5.398V24H0V.048z',
    ],
  },
  // Apple logo only (no "tv" wordmark)
  apple: {
    kind: 'paths',
    color: '#F5F5F7',
    paths: [
      'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701',
    ],
  },
  // Amazon smile + compact “a” (no Prime Video wordmark plate)
  prime: {
    kind: 'paths',
    color: '#00A8E1',
    paths: [
      'M.045 18.02c.072-.116.187-.124.348-.022 3.636 2.11 7.594 3.166 11.87 3.166 2.852 0 5.668-.533 8.447-1.595l.315-.14c.138-.06.234-.1.293-.13.226-.088.39-.046.525.13.12.174.09.336-.12.48-.256.19-.6.41-1.006.654-1.244.743-2.64 1.316-4.185 1.726a17.617 17.617 0 01-10.951-.577 17.88 17.88 0 01-5.43-3.35c-.1-.074-.151-.15-.151-.22 0-.047.021-.09.051-.13z',
      'M12 3.2c-2.2 0-3.7 1.35-3.7 3.55 0 2.35 1.35 3.55 3.55 3.55.95 0 1.75-.35 2.35-.95l.05.7h1.85V6.9c0-2.35-1.4-3.7-4.1-3.7zm.15 1.7c1.15 0 1.85.7 1.85 1.85v.15c-.45.55-1.1.9-1.9.9-1.15 0-1.85-.7-1.85-1.9 0-1.1.7-1.85 1.9-1.85z',
    ],
  },
  // Max wordmark (skip TMDB “Max Amazon Channel” / bundle plates)
  max: { kind: 'mark', color: '#002BE7', text: 'max', textScale: 0.42 },
  // Paramount+ — readable "P+", not a confusing pi glyph
  paramountplus: { kind: 'mark', color: '#0064FF', text: 'P+', textScale: 0.5 },
  // Plex chevron (no wordmark)
  plex: {
    kind: 'paths',
    color: '#EBAF00',
    paths: ['M3.2 2.4 16.8 12 3.2 21.6V2.4z'],
  },
  youtube: {
    kind: 'paths',
    color: '#FF0000',
    paths: [
      'M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z',
    ],
  },
  fandango: { kind: 'mark', color: '#FF7300', text: 'F', textScale: 0.58 },
  googleplay: {
    kind: 'paths',
    color: '#34A853',
    paths: [
      'M3.609 1.814L13.792 12 3.61 22.186a.996.996 0 0 1-.61-.92V2.734a1 1 0 0 1 .609-.92zm10.89 10.893l2.302 2.302-10.937 6.333 8.635-8.635zm3.199-1.8l2.807 1.626a1 1 0 0 1 0 1.734l-2.808 1.626L15.398 12l2.3-2.093zM5.864 2.658L16.8 8.99l-2.302 2.302-8.634-8.634z',
    ],
  },
  disney: { kind: 'mark', color: '#113CCF', text: 'd+', textScale: 0.55 },
  hulu: { kind: 'mark', color: '#1CE783', text: 'hulu', textScale: 0.4 },
  peacock: { kind: 'mark', color: '#FFA300', text: 'P', textScale: 0.55 },
};

const BY_ID: Record<number, string> = {
  8: 'netflix',
  1796: 'netflix',
  175: 'netflix',
  9: 'prime',
  119: 'prime',
  10: 'prime',
  613: 'prime',
  2100: 'prime',
  350: 'apple',
  2: 'apple',
  2243: 'apple',
  1899: 'max',
  1825: 'max',
  531: 'paramountplus',
  2303: 'paramountplus',
  2616: 'paramountplus',
  582: 'paramountplus',
  633: 'paramountplus',
  538: 'plex',
  192: 'youtube',
  188: 'youtube',
  235: 'youtube',
  2528: 'youtube',
  386: 'peacock',
  387: 'peacock',
  7: 'fandango',
  332: 'fandango',
  60: 'fandango',
  3: 'googleplay',
};

const NAME_RULES: Array<[string, string]> = [
  ['netflix', 'netflix'],
  ['paramount', 'paramountplus'],
  ['peacock', 'peacock'],
  // Max before amazon/prime — TMDB names like "Max Amazon Channel"
  ['hbo', 'max'],
  ['max', 'max'],
  ['prime', 'prime'],
  ['amazon', 'prime'],
  ['disney', 'disney'],
  ['hulu', 'hulu'],
  ['apple', 'apple'],
  ['plex', 'plex'],
  ['youtube', 'youtube'],
  ['fandango', 'fandango'],
  ['vudu', 'fandango'],
  ['google', 'googleplay'],
];

/** Brands whose curated marks beat TMDB/JustWatch plates (bundles, channels). */
const PREFER_GLYPH = new Set(['max']);

export function resolveProviderBrand(id: number, name: string): string | null {
  return BY_ID[id] || NAME_RULES.find(([n]) => name.toLowerCase().includes(n))?.[1] || null;
}

export function resolveProviderGlyph(id: number, name: string): ProviderGlyph | null {
  const key = resolveProviderBrand(id, name);
  return key ? GLYPHS[key] || null : null;
}

export function preferCuratedProviderGlyph(id: number, name: string): boolean {
  const key = resolveProviderBrand(id, name);
  return Boolean(key && PREFER_GLYPH.has(key));
}
