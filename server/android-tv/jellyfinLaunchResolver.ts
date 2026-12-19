import type { LaunchMediaInput, ResolvedProviderLaunch } from './androidTvTypes.js';
import { getProvider } from './androidTvProviderRegistry.js';

/**
 * Jellyfin Android TV does not support http web deep links.
 * Title open uses VIEW with the item id as data (Leanback / StartupActivity).
 * `launchUrl` is set to the raw item id so the coordinator can use startJellyfinItem.
 */
export async function resolveJellyfinLaunch(input: {
  media: LaunchMediaInput;
}): Promise<ResolvedProviderLaunch> {
  const def = getProvider('jellyfin');
  const itemId = input.media.jellyfinId?.trim();
  if (!itemId || !/^[a-zA-Z0-9_-]+$/.test(itemId)) {
    return {
      provider: 'jellyfin',
      packageName: def.packageName,
      displayName: def.displayName,
      canOpenTitle: false,
      canOpenApp: true,
    };
  }

  return {
    provider: 'jellyfin',
    packageName: def.packageName,
    displayName: def.displayName,
    launchUrl: itemId,
    canOpenTitle: true,
    canOpenApp: true,
  };
}
