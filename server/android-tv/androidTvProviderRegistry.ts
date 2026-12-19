import type { AndroidTvProviderDef, AndroidTvProviderKey } from './androidTvTypes.js';
import { AndroidTvError } from './androidTvErrors.js';
import { isSafeToken } from './androidTvDeviceRegistry.js';

/** Exact Android package name pattern. */
export const PACKAGE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

export const ANDROID_TV_PROVIDERS: Record<AndroidTvProviderKey, AndroidTvProviderDef> = {
  netflix: {
    key: 'netflix',
    displayName: 'Netflix',
    packageName: 'com.netflix.ninja',
    allowedHosts: ['netflix.com', 'www.netflix.com'],
    nameAliases: ['netflix'],
  },
  prime_video: {
    key: 'prime_video',
    displayName: 'Prime Video',
    packageName: 'com.amazon.amazonvideo.livingroom',
    allowedHosts: [
      'amazon.com',
      'www.amazon.com',
      'primevideo.com',
      'www.primevideo.com',
      'watch.amazon.com',
      'app.primevideo.com',
    ],
    nameAliases: ['amazon prime video', 'prime video', 'amazon video', 'prime'],
  },
  disney_plus: {
    key: 'disney_plus',
    displayName: 'Disney+',
    packageName: 'com.disney.disneyplus',
    allowedHosts: ['disneyplus.com', 'www.disneyplus.com'],
    nameAliases: ['disney+', 'disney plus', 'disney'],
  },
  hulu: {
    key: 'hulu',
    displayName: 'Hulu',
    packageName: 'com.hulu.livingroomplus',
    allowedHosts: ['hulu.com', 'www.hulu.com'],
    nameAliases: ['hulu'],
  },
  max: {
    key: 'max',
    displayName: 'Max',
    packageName: 'com.wbd.stream',
    allowedHosts: ['max.com', 'www.max.com', 'play.hbomax.com', 'play.max.com'],
    nameAliases: ['max', 'hbo max', 'hbomax'],
  },
  paramount_plus: {
    key: 'paramount_plus',
    displayName: 'Paramount+',
    packageName: 'com.cbs.ott',
    allowedHosts: ['paramountplus.com', 'www.paramountplus.com'],
    nameAliases: ['paramount+', 'paramount plus', 'paramount'],
  },
  peacock: {
    key: 'peacock',
    displayName: 'Peacock',
    packageName: 'com.peacocktv.peacockandroid',
    allowedHosts: ['peacocktv.com', 'www.peacocktv.com'],
    nameAliases: ['peacock'],
  },
  apple_tv: {
    key: 'apple_tv',
    displayName: 'Apple TV',
    packageName: 'com.apple.atve.androidtv.appletv',
    allowedHosts: ['tv.apple.com', 'apple.com', 'www.apple.com'],
    nameAliases: ['apple tv', 'apple tv+', 'apple tv plus', 'apple'],
  },
  youtube: {
    key: 'youtube',
    displayName: 'YouTube',
    packageName: 'com.google.android.youtube.tv',
    allowedHosts: [
      'youtube.com',
      'www.youtube.com',
      'youtu.be',
      'm.youtube.com',
      'tv.youtube.com',
    ],
    nameAliases: ['youtube', 'youtube tv'],
  },
  jellyfin: {
    key: 'jellyfin',
    displayName: 'Jellyfin',
    packageName: 'org.jellyfin.androidtv',
    allowedHosts: [],
    nameAliases: ['jellyfin'],
  },
};

export function listProviders(): AndroidTvProviderDef[] {
  return Object.values(ANDROID_TV_PROVIDERS);
}

export function getProvider(key: string): AndroidTvProviderDef {
  const normalized = key.trim().toLowerCase().replace(/\s+/g, '_').replace(/\+/g, '_plus');
  const direct = ANDROID_TV_PROVIDERS[normalized as AndroidTvProviderKey];
  if (direct) return direct;

  const byAlias = listProviders().find((p) => p.nameAliases.includes(key.trim().toLowerCase()));
  if (byAlias) return byAlias;

  throw new AndroidTvError(
    'UNSUPPORTED_PROVIDER',
    `Provider “${key}” cannot be launched on the TV yet.`,
    400
  );
}

export function resolveProviderKeyFromName(name: string): AndroidTvProviderKey | null {
  try {
    return getProvider(name).key;
  } catch {
    return null;
  }
}

export function assertValidPackageName(packageName: string): void {
  if (!PACKAGE_NAME_RE.test(packageName) || !isSafeToken(packageName)) {
    throw new AndroidTvError('INVALID_REQUEST', 'Invalid Android package name', 400);
  }
}

export function hostAllowedForProvider(provider: AndroidTvProviderDef, hostname: string): boolean {
  const host = hostname.toLowerCase();
  return provider.allowedHosts.some((h) => h.toLowerCase() === host);
}

/** Exact package match against `pm list packages` lines. */
export function packageInstalled(pmListOutput: string, packageName: string): boolean {
  assertValidPackageName(packageName);
  const needle = `package:${packageName}`;
  return pmListOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line === needle);
}
