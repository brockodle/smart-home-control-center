import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { isPrivateIp } from '../lib/net.js';
import { requireAuth, verifyAuthToken } from '../middleware/requireAuth.js';

export const authRouter = Router();

const DAY_MS = 24 * 60 * 60 * 1000;

function wantsSecureCookie(req: Request): boolean {
  const mode = config.auth.cookieSecure;
  if (mode === 'true' || mode === '1' || mode === 'yes') return true;
  if (mode === 'false' || mode === '0' || mode === 'no') return false;
  return Boolean(req.secure);
}

function cookieMaxAgeMs(req: Request): number {
  const days = wantsSecureCookie(req)
    ? config.auth.cookieMaxAgeDaysSecure
    : config.auth.cookieMaxAgeDaysLan;
  return Math.max(1, days) * DAY_MS;
}

function setSessionCookie(req: Request, res: Response, token: string) {
  const secure = wantsSecureCookie(req);
  res.cookie(config.auth.cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: cookieMaxAgeMs(req),
  });
}

function clearSessionCookie(req: Request, res: Response) {
  const secure = wantsSecureCookie(req);
  res.clearCookie(config.auth.cookieName, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  });
}

/** Public clients: tight limit. Private/loopback (kiosk/LAN): effectively skipped. */
const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => isPrivateIp(req.ip),
  message: { error: 'too_many_attempts' },
});

authRouter.post('/login', loginRateLimit, async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const code = String(req.body?.code || req.body?.otp || req.body?.password || '').replace(/\s+/g, '');
  if (!username || !code) {
    res.status(400).json({ error: 'username and code required' });
    return;
  }
  if (!config.auth.configured) {
    res.status(503).json({ error: 'auth_not_configured' });
    return;
  }

  try {
    const upstream = await fetch(`${config.auth.apiUrl}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ username, code }),
    });
    const data = (await upstream.json().catch(() => ({}))) as {
      token?: string;
      user?: { id: number | string; username: string };
      expiresAt?: string | null;
      error?: string;
    };
    if (!upstream.ok || !data.token || !data.user) {
      const status =
        upstream.status === 401 || upstream.status === 429 ? upstream.status : 502;
      res.status(status).json({
        error: data.error || 'login_failed',
      });
      return;
    }

    // Must verify with *this* app's JWT_SECRET. A secret mismatch used to accept
    // login in-memory then 401 every API call → login↔home flicker.
    const user = verifyAuthToken(data.token);
    if (!user) {
      res.status(502).json({
        error: 'jwt_secret_mismatch',
        message: 'Auth token could not be verified — JWT_SECRET must match the auth service',
      });
      return;
    }
    setSessionCookie(req, res, data.token);
    // Cookie-first: do not return JWT to the browser (reduces XSS session theft).
    res.json({
      user,
      expiresAt: data.expiresAt ?? null,
    });
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

authRouter.post('/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
