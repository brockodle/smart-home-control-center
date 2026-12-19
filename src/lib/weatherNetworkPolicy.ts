/**
 * Weather location policy: device raw coords vs manual-sticky.
 * Never use effectiveType/rtt/downlink — only connection.type when present.
 */

export type WeatherLocationMode = 'auto' | 'roaming' | 'stationary';

export type WeatherLocationPolicy = 'device' | 'manual-sticky';

export type BrowserConnectionType = 'wifi' | 'cellular' | 'ethernet' | 'other' | 'unknown';

type NetworkConnectionLike = {
  type?: string;
};

/** Return navigator.connection.type only — never invent from effectiveType. */
export function getBrowserConnectionType(
  connection: NetworkConnectionLike | null | undefined = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { connection?: NetworkConnectionLike }).connection
    : undefined
): BrowserConnectionType {
  const raw = typeof connection?.type === 'string' ? connection.type.trim().toLowerCase() : '';
  if (!raw) return 'unknown';
  if (raw === 'wifi' || raw === 'cellular' || raw === 'ethernet') return raw;
  if (raw === 'wimax' || raw === 'bluetooth') return 'other';
  return 'other';
}

export function isPrivateLanAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const v = ip.replace(/^::ffff:/i, '').trim().toLowerCase();
  if (v === '::1' || v === 'localhost') return true;
  if (v.startsWith('127.')) return true;
  if (v.startsWith('10.')) return true;
  if (v.startsWith('192.168.')) return true;
  if (v.startsWith('169.254.')) return true;
  const m = /^172\.(\d+)\./.exec(v);
  if (m) {
    const n = Number(m[1]);
    if (n >= 16 && n <= 31) return true;
  }
  // Tailscale / CGNAT — treat as "home-like" for sticky manual on this homelab.
  if (v.startsWith('100.')) {
    const second = Number(v.split('.')[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

/**
 * Now Playing / homelab transport: useful on Wi‑Fi/ethernet, or on a private LAN.
 * Cellular and public-IP clients without Wi‑Fi/ethernet are treated as remote.
 * Unknown (no Network Information API + LAN hint pending) stays allowed so kiosk/desktop keep working.
 */
export function isNowPlayingNetworkAllowed(input: {
  connectionType: BrowserConnectionType;
  onPrivateLan: boolean | null;
}): boolean {
  if (input.connectionType === 'cellular') return false;
  // Prefer connection.type so home Wi‑Fi via a public hostname still works.
  if (input.connectionType === 'wifi' || input.connectionType === 'ethernet') return true;
  if (input.onPrivateLan === false) return false;
  if (input.onPrivateLan === true) return true;
  return true;
}

/**
 * Resolve SoT policy.
 * Order: explicit debug mode → connection.type → onPrivateLan → viewport heuristic.
 */
export function resolveWeatherLocationPolicy(input: {
  mode: WeatherLocationMode;
  connectionType: BrowserConnectionType;
  onPrivateLan: boolean | null;
  /** True for narrow/touch-like viewports when falling back. */
  preferRoamingFallback?: boolean;
}): WeatherLocationPolicy {
  if (input.mode === 'roaming') return 'device';
  if (input.mode === 'stationary') return 'manual-sticky';

  if (input.connectionType === 'wifi' || input.connectionType === 'ethernet') {
    return 'manual-sticky';
  }
  if (input.connectionType === 'cellular') {
    return 'device';
  }

  if (input.onPrivateLan === true) return 'manual-sticky';
  if (input.onPrivateLan === false) return 'device';

  return input.preferRoamingFallback ? 'device' : 'manual-sticky';
}
