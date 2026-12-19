import { config } from '../config.js';

/** Standard Home Assistant API headers when HA_TOKEN is set. */
export function haHeaders(extra?: HeadersInit): HeadersInit {
  return {
    Authorization: `Bearer ${config.ha.token}`,
    'Content-Type': 'application/json',
    ...(extra || {}),
  };
}

/** Auth-only headers (no Content-Type) for GET/stream calls. */
export function haAuthHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${config.ha.token}`,
    Accept: 'application/json',
  };
}
