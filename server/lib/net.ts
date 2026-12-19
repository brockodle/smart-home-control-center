/** Network / origin helpers for LAN + public tunnel access. */

export function normalizeIp(ip: string | undefined): string {
  if (!ip) return '';
  return ip.replace(/^::ffff:/, '').trim();
}

/** Loopback or RFC1918 — used to relax rate limits on kiosk/LAN. */
export function isPrivateIp(ip: string | undefined): boolean {
  const v = normalizeIp(ip);
  if (!v) return false;
  if (v === '127.0.0.1' || v === '::1' || v === 'localhost') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(v)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(v)) return true;
  return false;
}

export function isLanHostname(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

export function isLanOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const { hostname } = new URL(origin);
    return isLanHostname(hostname);
  } catch {
    return false;
  }
}

/** True when the browser is hitting a LAN / loopback URL (not public tunnel Host). */
export function isLanHttpRequest(req: {
  get?(name: string): string | undefined;
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}): boolean {
  const header = (name: string) => {
    if (typeof req.get === 'function') return req.get(name);
    const raw = req.headers?.[name.toLowerCase()];
    return Array.isArray(raw) ? raw[0] : raw;
  };
  const origin = header('origin');
  if (origin) {
    if (!isLanOrigin(origin)) return false;
  } else {
    const referer = header('referer');
    if (referer) {
      try {
        if (!isLanHostname(new URL(referer).hostname)) return false;
      } catch {
        return false;
      }
    } else {
      const hostHeader = header('host') || '';
      const hostname = hostHeader.split(':')[0];
      if (!isLanHostname(hostname)) return false;
    }
  }
  const remote = normalizeIp(req.ip || req.socket?.remoteAddress);
  // Missing remote (tests) — rely on Origin/Host only.
  if (remote && !isPrivateIp(remote)) return false;
  return true;
}

export function parseOriginList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

export function isAllowedOrigin(origin: string | undefined, publicOrigins: string[]): boolean {
  if (!origin) return true;
  if (isLanOrigin(origin)) return true;
  try {
    const normalized = origin.replace(/\/$/, '');
    if (publicOrigins.some((o) => o === normalized)) return true;
    const host = new URL(origin).origin;
    if (publicOrigins.some((o) => o === host)) return true;
    return false;
  } catch {
    return false;
  }
}
