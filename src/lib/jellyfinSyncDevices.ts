/**
 * Collapse Jellyfin /Sessions that are the same physical box
 * (e.g. Roku client "Streaming Stick 4K" ≡ configured "Rock U").
 * Sync device list is Sessions-only; TV config only supplies friendly labels.
 */

/**
 * UI chrome for Sync play / Sync timelines. Keep API + helpers; hide while
 * Jellyfin-for-Roku deep-link / seek bugs make multi-device sync unreliable.
 */
export const JELLYFIN_SYNC_UI_ENABLED = false;

export type SyncDeviceFamily = 'rock-u' | 'power-crystal' | 'rivendell' | string;

/** Stable family id for a Jellyfin DeviceName / TV label / device id. */
export function jellyfinSyncDeviceFamily(
  nameOrId: string | null | undefined
): SyncDeviceFamily {
  const label = String(nameOrId || '').toLowerCase().trim();
  if (label === 'rock-u') return 'rock-u';
  const raw = label.replace(/[^a-z0-9]+/g, '');
  if (!raw) return 'unknown';
  if (raw.includes('rocku') || raw.includes('streamingstick')) return 'rock-u';
  if (raw.includes('powercrystal')) return 'power-crystal';
  if (raw.includes('rivendell') || raw.includes('gameroomtv')) return 'rivendell';
  return raw;
}

export type SyncSessionLike = {
  Id?: string;
  DeviceName?: string;
  Client?: string;
  NowPlayingItem?: { Id?: string } | null;
  PlayState?: { PositionTicks?: number; IsPaused?: boolean } | null;
};

/** Keep one session per physical device; prefer furthest playhead, then named room TVs. */
export function dedupeSessionsByDeviceFamily<T extends SyncSessionLike>(sessions: T[]): T[] {
  const best = new Map<string, T>();
  for (const s of sessions) {
    if (!s.Id) continue;
    const family = jellyfinSyncDeviceFamily(s.DeviceName || s.Client || s.Id);
    const prev = best.get(family);
    if (!prev) {
      best.set(family, s);
      continue;
    }
    const prevTicks = Number(prev.PlayState?.PositionTicks) || 0;
    const nextTicks = Number(s.PlayState?.PositionTicks) || 0;
    if (nextTicks > prevTicks) {
      best.set(family, s);
      continue;
    }
    if (nextTicks < prevTicks) continue;
    // Tie-break: prefer a recognizable room name over generic stick model names.
    const prevLabel = `${prev.DeviceName || ''} ${prev.Client || ''}`;
    const nextLabel = `${s.DeviceName || ''} ${s.Client || ''}`;
    const prevNice = /rock.?u|power.?crystal|rivendell/i.test(prevLabel);
    const nextNice = /rock.?u|power.?crystal|rivendell/i.test(nextLabel);
    if (nextNice && !prevNice) best.set(family, s);
  }
  return [...best.values()];
}

/** Friendly label for a family when we know the configured TV name. */
export function friendlySyncDeviceLabel(
  family: SyncDeviceFamily,
  fallback: string,
  tvNames?: Array<{ id: string; name: string }>
): string {
  const fromTv = (tvNames || []).find((d) => jellyfinSyncDeviceFamily(d.id) === family || jellyfinSyncDeviceFamily(d.name) === family);
  if (fromTv?.name) return fromTv.name;
  if (family === 'rock-u') return 'Rock U';
  if (family === 'power-crystal') return 'Power Crystal';
  if (family === 'rivendell') return 'Rivendell';
  return fallback;
}
