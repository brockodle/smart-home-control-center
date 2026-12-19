/** True when the client address is loopback / RFC1918 / link-local / CGNAT (100.64/10). */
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
  if (v.startsWith('100.')) {
    const second = Number(v.split('.')[1]);
    if (second >= 64 && second <= 127) return true;
  }
  return false;
}

export function clientIpFromRequest(req: {
  ip?: string;
  socket?: { remoteAddress?: string };
  headers?: Record<string, unknown>;
}): string {
  const xf = req.headers?.['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) {
    return xf.split(',')[0]?.trim() || '';
  }
  if (Array.isArray(xf) && typeof xf[0] === 'string') {
    return xf[0].split(',')[0]?.trim() || '';
  }
  return (req.ip || req.socket?.remoteAddress || '').trim();
}
