import type { RokuApp, RokuProviderDef, RokuProviderKey } from './rokuTypes.js';
import { RokuError } from './rokuErrors.js';

export const ROKU_PROVIDERS: Record<RokuProviderKey, RokuProviderDef> = {
  netflix: {
    key: 'netflix',
    displayName: 'Netflix',
    defaultChannelId: '12',
    nameAliases: ['netflix'],
    canDeepLink: true,
  },
  prime_video: {
    key: 'prime_video',
    displayName: 'Prime Video',
    defaultChannelId: '13',
    nameAliases: ['prime video', 'amazon prime video', 'amazon video', 'prime'],
    canDeepLink: true,
  },
  disney_plus: {
    key: 'disney_plus',
    displayName: 'Disney+',
    defaultChannelId: '291097',
    nameAliases: ['disney+', 'disney plus', 'disney'],
    canDeepLink: true,
  },
  hulu: {
    key: 'hulu',
    displayName: 'Hulu',
    defaultChannelId: '2285',
    nameAliases: ['hulu'],
    canDeepLink: true,
  },
  max: {
    key: 'max',
    displayName: 'Max',
    defaultChannelId: '61322',
    nameAliases: ['max', 'hbo max', 'hbomax'],
    canDeepLink: true,
  },
  paramount_plus: {
    key: 'paramount_plus',
    displayName: 'Paramount+',
    defaultChannelId: '31440',
    nameAliases: ['paramount+', 'paramount plus', 'paramount'],
    canDeepLink: true,
  },
  peacock: {
    key: 'peacock',
    displayName: 'Peacock',
    defaultChannelId: '593099',
    nameAliases: ['peacock'],
    canDeepLink: true,
  },
  apple_tv: {
    key: 'apple_tv',
    displayName: 'Apple TV',
    defaultChannelId: '551012',
    nameAliases: ['apple tv', 'apple tv+', 'apple tv plus', 'apple'],
    canDeepLink: true,
  },
  youtube: {
    key: 'youtube',
    displayName: 'YouTube',
    defaultChannelId: '837',
    nameAliases: ['youtube'],
    canDeepLink: true,
  },
  jellyfin: {
    key: 'jellyfin',
    displayName: 'Jellyfin',
    defaultChannelId: '592369',
    nameAliases: ['jellyfin'],
    canDeepLink: true,
  },
};

export function listRokuProviders(): RokuProviderDef[] {
  return Object.values(ROKU_PROVIDERS);
}

export function getRokuProvider(key: string): RokuProviderDef {
  const normalized = key.trim().toLowerCase().replace(/\s+/g, '_');
  const direct = ROKU_PROVIDERS[normalized as RokuProviderKey];
  if (direct) return direct;
  const byAlias = listRokuProviders().find((p) => p.nameAliases.includes(key.trim().toLowerCase()));
  if (byAlias) return byAlias;
  throw new RokuError(
    'UNSUPPORTED_PROVIDER',
    `Provider “${key}” cannot be launched on Roku yet.`,
    400
  );
}

export function resolveRokuProviderKeyFromName(name: string): RokuProviderKey | null {
  try {
    return getRokuProvider(name).key;
  } catch {
    return null;
  }
}

/** Prefer installed channel id from /query/apps; fall back to default. */
export function resolveChannelId(
  def: RokuProviderDef,
  installed: RokuApp[] | null | undefined
): string {
  if (installed?.length) {
    for (const alias of def.nameAliases) {
      const hit = installed.find((a) => a.name.toLowerCase().includes(alias));
      if (hit?.id) return hit.id;
    }
  }
  return def.defaultChannelId;
}

export function channelInstalled(
  installed: RokuApp[] | null | undefined,
  channelId: string
): boolean {
  if (!installed) return true; // unknown (limited mode) — try launch anyway
  return installed.some((a) => a.id === channelId);
}
