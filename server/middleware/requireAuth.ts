import type { Request, Response, NextFunction } from 'express';
import type { IncomingMessage } from 'node:http';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export type AuthUser = {
  id: number | string;
  username: string;
};

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      authToken?: string;
    }
  }
}

type HeaderSource = Pick<IncomingMessage, 'headers'>;

function extractToken(req: HeaderSource): string | null {
  const header = req.headers.authorization || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(Array.isArray(header) ? header[0] : header);
  if (bearer?.[1]) return bearer[1].trim();

  const cookieName = config.auth.cookieName;
  const cookieHeaderRaw = req.headers.cookie || '';
  const cookieHeader = Array.isArray(cookieHeaderRaw) ? cookieHeaderRaw.join('; ') : cookieHeaderRaw;
  for (const part of cookieHeader.split(';')) {
    const [rawKey, ...rest] = part.trim().split('=');
    if (rawKey === cookieName) {
      const value = rest.join('=').trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function verifyAuthToken(token: string): AuthUser | null {
  if (!config.auth.jwtSecret) return null;
  try {
    const payload = jwt.verify(token, config.auth.jwtSecret) as {
      sub?: number | string;
      username?: string;
    };
    if (payload.sub == null || !payload.username) return null;
    return { id: payload.sub, username: String(payload.username) };
  } catch {
    return null;
  }
}

export function readAuthToken(req: HeaderSource): string | null {
  return extractToken(req);
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!config.auth.jwtSecret) {
    res.status(503).json({ error: 'auth_not_configured' });
    return;
  }
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const user = verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  req.user = user;
  req.authToken = token;
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (token) {
    const user = verifyAuthToken(token);
    if (user) {
      req.user = user;
      req.authToken = token;
    }
  }
  next();
}
