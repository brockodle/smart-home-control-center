import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import jwt from 'jsonwebtoken';
import type { Page } from '@playwright/test';

/** Load KEY=value pairs from repo `.env` without printing secrets. */
function loadEnvFile(): Record<string, string> {
  const path = resolve(process.cwd(), '.env');
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

const env = { ...loadEnvFile(), ...process.env };

export function mintSessionCookie(): { name: string; value: string } {
  const secret = env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET missing — needed to mint an e2e session cookie');
  }
  const token = jwt.sign(
    { sub: 'e2e', username: 'e2e' },
    secret,
    { expiresIn: '2h' }
  );
  return {
    name: env.AUTH_COOKIE_NAME || 'touchscreen_session',
    value: token,
  };
}

/** Install a valid session cookie for the app origin, then open a path. */
export async function gotoAuthed(page: Page, path: string) {
  const cookie = mintSessionCookie();
  const base = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173/picontrol/';
  const url = new URL(base);
  // Prefer `url` so IP hosts (e.g. Pi LAN) and localhost both attach correctly.
  await page.context().addCookies([
    {
      name: cookie.name,
      value: cookie.value,
      url: url.origin + '/',
      httpOnly: true,
      secure: url.protocol === 'https:',
      sameSite: 'Lax',
    },
  ]);
  await page.goto(path);
}
