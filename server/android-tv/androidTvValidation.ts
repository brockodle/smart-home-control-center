const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function isSafeToken(value: string): boolean {
  if (!value || CONTROL_CHARS.test(value)) return false;
  if (/[;&|`$<>\\]/.test(value)) return false;
  return true;
}

export function isValidLanHost(host: string): boolean {
  if (!isSafeToken(host)) return false;
  if (host === 'localhost') return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts.some((n) => n > 255)) return false;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 127) return true;
    return false;
  }
  return /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/.test(
    host
  );
}

export function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}
