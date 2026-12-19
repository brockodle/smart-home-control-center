/** Map IGDB platform names → local official brand SVG marks. */

import { withAppBase } from './appBase';

export type PlatformIconDef = {
  /** File slug under /platform-icons/{slug}.svg */
  slug: string;
  /** Short label for title / fallback glyph */
  label: string;
};

/**
 * Order matters: more specific rules first (PS5 before PlayStation, Switch before Nintendo).
 * Matching is case-insensitive substring on the IGDB platform name.
 */
const NAME_RULES: Array<[string, PlatformIconDef]> = [
  ['playstation 5', { slug: 'playstation5', label: 'PS5' }],
  ['playstation5', { slug: 'playstation5', label: 'PS5' }],
  ['ps5', { slug: 'playstation5', label: 'PS5' }],
  ['playstation 4', { slug: 'playstation4', label: 'PS4' }],
  ['playstation4', { slug: 'playstation4', label: 'PS4' }],
  ['ps4', { slug: 'playstation4', label: 'PS4' }],
  ['playstation', { slug: 'playstation', label: 'PS' }],
  ['psp', { slug: 'playstation', label: 'PSP' }],
  ['ps vita', { slug: 'playstation', label: 'Vita' }],
  ['xbox series', { slug: 'xbox', label: 'Xbox' }],
  ['xbox one', { slug: 'xbox', label: 'Xbox' }],
  ['xbox 360', { slug: 'xbox', label: 'Xbox' }],
  ['xbox', { slug: 'xbox', label: 'Xbox' }],
  ['nintendo switch', { slug: 'nintendoswitch', label: 'Switch' }],
  ['switch', { slug: 'nintendoswitch', label: 'Switch' }],
  ['nintendo', { slug: 'nintendo', label: 'Nintendo' }],
  ['wii', { slug: 'nintendo', label: 'Wii' }],
  ['gamecube', { slug: 'nintendo', label: 'GCN' }],
  ['game boy', { slug: 'nintendo', label: 'GB' }],
  ['microsoft windows', { slug: 'windows', label: 'PC' }],
  ['windows', { slug: 'windows', label: 'PC' }],
  ['pc (microsoft', { slug: 'windows', label: 'PC' }],
  ['steam deck', { slug: 'steam', label: 'Deck' }],
  ['steamOS', { slug: 'steam', label: 'Steam' }],
  ['steam', { slug: 'steam', label: 'Steam' }],
  ['mac', { slug: 'apple', label: 'Mac' }],
  ['ios', { slug: 'apple', label: 'iOS' }],
  ['apple', { slug: 'apple', label: 'Apple' }],
  ['android', { slug: 'android', label: 'Android' }],
  ['linux', { slug: 'linux', label: 'Linux' }],
  ['epic', { slug: 'epicgames', label: 'Epic' }],
  ['pc', { slug: 'windows', label: 'PC' }],
];

/** Main consoles + desktop/mobile PC families — one chip per slug. */
const MAIN_SLUG_ORDER = [
  'playstation5',
  'playstation4',
  'xbox',
  'nintendoswitch',
  'windows',
  'apple',
  'android',
] as const;

const MAIN_SLUGS = new Set<string>(MAIN_SLUG_ORDER);

export function resolvePlatformIcon(platformName: string): PlatformIconDef | null {
  const n = platformName.trim().toLowerCase();
  if (!n) return null;
  for (const [needle, def] of NAME_RULES) {
    if (n.includes(needle.toLowerCase())) return def;
  }
  return null;
}

export function platformIconUrl(slug: string): string {
  return withAppBase(`/platform-icons/${slug}.svg`);
}

export type MainPlatformChip = PlatformIconDef & {
  /** IGDB names folded into this chip (for tooltip). */
  names: string[];
};

/**
 * Collapse IGDB's long platform lists (Xbox One + Series, Mac + iOS, …)
 * into one icon per main console / PC family. Drops stores, Linux, legacy
 * Nintendo handhelds, and unknown letter-fallback platforms.
 */
export function uniqueMainPlatforms(platformNames: string[]): MainPlatformChip[] {
  const bySlug = new Map<string, MainPlatformChip>();
  for (const name of platformNames) {
    const def = resolvePlatformIcon(name);
    if (!def || !MAIN_SLUGS.has(def.slug)) continue;
    const existing = bySlug.get(def.slug);
    if (existing) {
      if (!existing.names.includes(name)) existing.names.push(name);
      continue;
    }
    bySlug.set(def.slug, { ...def, names: [name] });
  }
  return MAIN_SLUG_ORDER.map((slug) => bySlug.get(slug)).filter(
    (c): c is MainPlatformChip => Boolean(c)
  );
}
