import { config } from '../config.js';

let tvdbTokenCache: { token: string; at: number } | null = null;

/** Shared TVDB bearer token (cached ~20 minutes). */
export async function getTvdbToken(): Promise<string | null> {
  if (!config.tvdb.apiKey) return null;
  if (tvdbTokenCache && Date.now() - tvdbTokenCache.at < 20 * 60 * 1000) {
    return tvdbTokenCache.token;
  }
  try {
    const login = await fetch('https://api4.thetvdb.com/v4/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ apikey: config.tvdb.apiKey }),
      signal: AbortSignal.timeout(8000),
    });
    if (!login.ok) return null;
    const loginData = (await login.json()) as { data?: { token?: string } };
    const token = loginData.data?.token || null;
    if (token) tvdbTokenCache = { token, at: Date.now() };
    return token;
  } catch {
    return null;
  }
}
