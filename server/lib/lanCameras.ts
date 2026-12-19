import fs from 'node:fs';
import { CONFIG_PATH, config } from '../config.js';

export type LanCameraConfig = {
  id: string;
  name: string;
  streamUrl: string;
  snapshotUrl?: string;
  enabled?: boolean;
};

export type PublicLanCamera = {
  id: string;
  name: string;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function resolveUrls(raw: Record<string, unknown>): { streamUrl: string; snapshotUrl?: string } | null {
  const streamUrl = typeof raw.streamUrl === 'string' ? raw.streamUrl.trim() : '';
  const snapshotUrl =
    typeof raw.snapshotUrl === 'string' && raw.snapshotUrl.trim()
      ? raw.snapshotUrl.trim()
      : undefined;
  if (streamUrl) return { streamUrl, snapshotUrl };

  // Prefer env-backed base URL (FOREST_CAM_URL) when baseUrlEnv is set or id is forest-cam.
  const baseUrlEnv = typeof raw.baseUrlEnv === 'string' ? raw.baseUrlEnv.trim() : '';
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const fromEnv =
    (baseUrlEnv && process.env[baseUrlEnv]?.trim()) ||
    (id === 'forest-cam' ? config.forestCam.url : '') ||
    '';
  const base = fromEnv.replace(/\/$/, '');
  if (!base) return null;
  return {
    streamUrl: `${base}/stream`,
    snapshotUrl: snapshotUrl || `${base}/snapshot`,
  };
}

function parseLanCamera(raw: unknown): LanCameraConfig | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!id || !name) return null;
  const urls = resolveUrls(raw);
  if (!urls) return null;
  return {
    id,
    name,
    streamUrl: urls.streamUrl,
    snapshotUrl: urls.snapshotUrl,
    enabled: raw.enabled !== false,
  };
}

export function readLanCameras(): LanCameraConfig[] {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as {
      lanCameras?: unknown;
    };
    if (!Array.isArray(raw.lanCameras)) return [];
    return raw.lanCameras.map(parseLanCamera).filter((c): c is LanCameraConfig => Boolean(c));
  } catch {
    return [];
  }
}

export function findLanCamera(id: string): LanCameraConfig | undefined {
  return readLanCameras().find((c) => c.id === id && c.enabled !== false);
}

/** Strip upstream URLs before exposing config to the browser. */
export function toPublicLanCameras(cameras: unknown): PublicLanCamera[] {
  if (!Array.isArray(cameras)) return [];
  return cameras
    .map(parseLanCamera)
    .filter((c): c is LanCameraConfig => c != null && c.enabled !== false)
    .map((c) => ({ id: c.id, name: c.name }));
}

/** Prefer Chromium MJPEG workaround query when the upstream is µStreamer-style. */
export function withMjpegBrowserParams(streamUrl: string): string {
  try {
    const u = new URL(streamUrl);
    if (!u.searchParams.has('advance_headers')) {
      u.searchParams.set('advance_headers', '1');
    }
    return u.toString();
  } catch {
    return streamUrl;
  }
}
