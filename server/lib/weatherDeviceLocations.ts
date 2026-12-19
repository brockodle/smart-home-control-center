/**
 * Durable weather places per client device.
 * Table-shaped rows in DATA_DIR (device_id, location, ip) — survives browser profile wipes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';
import { atomicWriteFile } from './atomicWrite.js';

export const WEATHER_DEVICE_LOCATIONS_PATH = `${DATA_DIR}/weather-device-locations.json`;

let pathOverride: string | null = null;

/** Test helper — point the store at a temp file. */
export function setWeatherDeviceLocationsPathForTests(p: string | null): void {
  pathOverride = p;
}

function storePath(): string {
  return pathOverride || WEATHER_DEVICE_LOCATIONS_PATH;
}

/** Parsed location payload stored in the `location` column. */
export type WeatherDeviceLocationPayload = {
  latitude: number;
  longitude: number;
  label: string;
};

/** One row: device_id + location blob + client ip. */
export type WeatherDeviceLocationRow = {
  deviceId: string;
  location: string;
  ip: string;
  updatedAt: string;
};

type StoreFile = { rows: WeatherDeviceLocationRow[] };

const DEVICE_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

export function normalizeClientIp(ip: string | undefined | null): string {
  if (!ip) return '';
  return ip.replace(/^::ffff:/i, '').trim().toLowerCase();
}

export function isValidWeatherDeviceId(id: string | undefined | null): boolean {
  return typeof id === 'string' && DEVICE_ID_RE.test(id.trim());
}

export function encodeWeatherLocationPayload(loc: WeatherDeviceLocationPayload): string {
  return JSON.stringify({
    latitude: loc.latitude,
    longitude: loc.longitude,
    label: (loc.label || '').trim() || 'Custom location',
  });
}

export function decodeWeatherLocationPayload(raw: string): WeatherDeviceLocationPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<WeatherDeviceLocationPayload>;
    const latitude = Number(parsed.latitude);
    const longitude = Number(parsed.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
    const label =
      typeof parsed.label === 'string' && parsed.label.trim()
        ? parsed.label.trim()
        : 'Custom location';
    return { latitude, longitude, label };
  } catch {
    return null;
  }
}

function emptyStore(): StoreFile {
  return { rows: [] };
}

function loadStore(): StoreFile {
  try {
    const filePath = storePath();
    if (!fs.existsSync(filePath)) return emptyStore();
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<StoreFile>;
    const rows = Array.isArray(raw.rows) ? raw.rows : [];
    return {
      rows: rows
        .filter(
          (r): r is WeatherDeviceLocationRow =>
            Boolean(r) &&
            typeof r === 'object' &&
            isValidWeatherDeviceId(r.deviceId) &&
            typeof r.location === 'string' &&
            typeof r.ip === 'string'
        )
        .map((r) => ({
          deviceId: r.deviceId.trim(),
          location: r.location,
          ip: normalizeClientIp(r.ip),
          updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : new Date().toISOString(),
        })),
    };
  } catch {
    return emptyStore();
  }
}

function saveStore(store: StoreFile): void {
  const filePath = storePath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  atomicWriteFile(filePath, JSON.stringify(store, null, 2));
}

function rowToPublic(row: WeatherDeviceLocationRow) {
  const loc = decodeWeatherLocationPayload(row.location);
  if (!loc) return null;
  return {
    deviceId: row.deviceId,
    ip: row.ip,
    latitude: loc.latitude,
    longitude: loc.longitude,
    label: loc.label,
    updatedAt: row.updatedAt,
  };
}

/** Lookup by device id, else by client IP (kiosk / sticky LAN after storage wipe). */
export function findWeatherDeviceLocation(input: {
  deviceId?: string | null;
  ip?: string | null;
}): ReturnType<typeof rowToPublic> {
  const store = loadStore();
  const deviceId = typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
  const ip = normalizeClientIp(input.ip);

  if (isValidWeatherDeviceId(deviceId)) {
    const byId = store.rows.find((r) => r.deviceId === deviceId);
    if (byId) return rowToPublic(byId);
  }
  if (ip) {
    const byIp = store.rows.find((r) => r.ip === ip);
    if (byIp) return rowToPublic(byIp);
  }
  return null;
}

/** Upsert row keyed by device id; rebind by IP when the browser minted a new id. */
export function upsertWeatherDeviceLocation(input: {
  deviceId: string;
  ip: string;
  latitude: number;
  longitude: number;
  label: string;
}): ReturnType<typeof rowToPublic> {
  if (!isValidWeatherDeviceId(input.deviceId)) {
    throw new Error('invalid deviceId');
  }
  const latitude = Number(input.latitude);
  const longitude = Number(input.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('invalid coordinates');
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    throw new Error('coordinates out of range');
  }

  const deviceId = input.deviceId.trim();
  const ip = normalizeClientIp(input.ip);
  const location = encodeWeatherLocationPayload({
    latitude,
    longitude,
    label: input.label,
  });
  const updatedAt = new Date().toISOString();
  const store = loadStore();

  let idx = store.rows.findIndex((r) => r.deviceId === deviceId);
  if (idx < 0 && ip) {
    idx = store.rows.findIndex((r) => r.ip === ip);
  }

  const row: WeatherDeviceLocationRow = { deviceId, location, ip, updatedAt };
  if (idx >= 0) store.rows[idx] = row;
  else store.rows.push(row);

  saveStore(store);
  return rowToPublic(row);
}

export function deleteWeatherDeviceLocation(input: {
  deviceId?: string | null;
  ip?: string | null;
}): boolean {
  const store = loadStore();
  const deviceId = typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
  const ip = normalizeClientIp(input.ip);
  const before = store.rows.length;
  store.rows = store.rows.filter((r) => {
    if (isValidWeatherDeviceId(deviceId) && r.deviceId === deviceId) return false;
    if (ip && r.ip === ip) return false;
    return true;
  });
  if (store.rows.length === before) return false;
  saveStore(store);
  return true;
}

/** Test helper */
export function clearWeatherDeviceLocationsForTests(): void {
  try {
    const filePath = storePath();
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    /* ignore */
  }
}
