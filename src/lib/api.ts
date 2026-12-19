import { withAppBase } from './appBase';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** True for fetch failures (offline, DNS, connection reset) — not HTTP error responses. */
export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  if (!(err instanceof Error)) return false;
  const msg = err.message.toLowerCase();
  return (
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed')
  );
}

export const APP_RECONNECT_EVENT = 'app:reconnect';

export function dispatchAppReconnect(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(APP_RECONNECT_EVENT));
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

export async function api<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const url = path.startsWith('/') ? withAppBase(path) : path;
  const method = (init?.method || 'GET').toUpperCase();
  const retries = method === 'GET' || method === 'HEAD' ? 2 : 0;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(init?.headers || {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Only treat *our* session failures as logout. Upstream proxies (HA/JF/etc.)
        // can return 401 for bad service tokens — that must not bounce the SPA to /login.
        if (res.status === 401 && !path.includes('/api/auth/login')) {
          const errCode = String((data as { error?: string }).error || '').toLowerCase();
          if (
            errCode === 'unauthorized' ||
            errCode === 'auth_required' ||
            errCode === 'invalid_token'
          ) {
            window.dispatchEvent(new Event('auth:unauthorized'));
          }
        }
        throw new ApiError(
          (data as { error?: string; message?: string }).message ||
            (data as { error?: string }).error ||
            res.statusText,
          res.status
        );
      }
      return data as T;
    } catch (err) {
      lastErr = err;
      if (err instanceof ApiError) throw err;
      if (!isNetworkError(err) || attempt >= retries) throw err;
      await sleep(400 * (attempt + 1));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export function openExternal(url: string) {
  window.location.href = url;
}
