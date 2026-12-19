import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { isAllowedOrigin } from '../lib/net.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Reject credentialed mutating API calls from unexpected Origins.
 * Missing Origin is allowed (same-origin navigations, some native clients).
 */
export function requireAllowedOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!MUTATING.has(req.method.toUpperCase())) {
    next();
    return;
  }
  if (!req.path.startsWith('/api/') && !req.originalUrl.startsWith('/api/')) {
    next();
    return;
  }
  // Login/logout/health stay origin-checked too when Origin is present.
  const origin = req.get('origin') || undefined;
  if (!origin) {
    next();
    return;
  }
  if (isAllowedOrigin(origin, config.publicOrigins)) {
    next();
    return;
  }
  res.status(403).json({ error: 'origin_not_allowed' });
}
