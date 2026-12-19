import { useEffect, useState } from 'react';
import { api } from './api';
import { isKioskViewport } from './osk';
import { afterPaintThenIdle } from './scheduleUi';
import { getDevDebugState, subscribeDevDebug } from './devDebug';
import {
  getBrowserConnectionType,
  resolveWeatherLocationPolicy,
  type WeatherLocationMode,
  type WeatherLocationPolicy,
} from './weatherNetworkPolicy';
import { MOBILE_MQ } from './useMediaQuery';

export type WeatherLocationSource = 'geo' | 'manual';

export type WeatherSessionLocation = {
  source: WeatherLocationSource;
  latitude: number;
  longitude: number;
  label: string;
  updatedAt: number;
  /** Horizontal accuracy in meters when source is geo (smaller = better). */
  accuracyM?: number;
};

const STORAGE_KEY = 'weatherSessionLocation';
/** Best-effort browser cache; server DATA_DIR is the durable source of truth. */
const PERSIST_KEY = 'weatherStickyLocation';
/** Opaque id for this browser install — paired with client IP on the server. */
const DEVICE_ID_KEY = 'weatherDeviceId';
const GEO_REFRESH_MS = 15 * 60_000;
const GEO_IMPROVE_RATIO = 0.85;
const GOOD_ENOUGH_M = 80;
/** Prefer not to replace a tight geo fix with a looser background sample. */
const MAX_BG_UPDATE_ACCURACY_M = 250;

const LISTENERS = new Set<(loc: WeatherSessionLocation | null) => void>();

let current: WeatherSessionLocation | null = null;
let started = false;
let geoTimer: number | null = null;
let geoInFlight = false;
let geoGen = 0;
let activeWatchId: number | null = null;
let onPrivateLan: boolean | null = null;

export type WeatherGeoPhase = 'idle' | 'locating' | 'failed';

type WeatherGeoStatus = {
  phase: WeatherGeoPhase;
  message: string;
};

let geoStatus: WeatherGeoStatus = { phase: 'idle', message: '' };
const GEO_LISTENERS = new Set<(status: WeatherGeoStatus) => void>();

function emitGeoStatus(next: WeatherGeoStatus) {
  geoStatus = next;
  for (const listener of GEO_LISTENERS) listener(geoStatus);
}

function setGeoStatus(phase: WeatherGeoPhase, message = '') {
  emitGeoStatus({ phase, message });
}

function emit(loc: WeatherSessionLocation | null) {
  current = loc;
  for (const listener of LISTENERS) listener(loc);
}

function formatAccuracyLabel(accuracyM: number): string {
  if (accuracyM >= 1000) return `±${(accuracyM / 1000).toFixed(1)} km`;
  return `±${Math.round(accuracyM)} m`;
}

function clearActiveWatch() {
  if (activeWatchId != null && typeof navigator !== 'undefined' && navigator.geolocation) {
    navigator.geolocation.clearWatch(activeWatchId);
  }
  activeWatchId = null;
}

function newWeatherDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `wx_${crypto.randomUUID().replace(/-/g, '')}`;
    }
  } catch {
    /* fall through */
  }
  return `wx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getWeatherDeviceId(): string {
  if (typeof window === 'undefined') return 'wx_server';
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_KEY)?.trim() || '';
    if (/^[a-zA-Z0-9_-]{8,80}$/.test(existing)) return existing;
    const id = newWeatherDeviceId();
    window.localStorage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    return newWeatherDeviceId();
  }
}

function adoptWeatherDeviceId(id: string | null | undefined): void {
  if (typeof window === 'undefined') return;
  const next = typeof id === 'string' ? id.trim() : '';
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(next)) return;
  try {
    window.localStorage.setItem(DEVICE_ID_KEY, next);
  } catch {
    /* ignore */
  }
}

async function saveDeviceLocationRemote(loc: WeatherSessionLocation): Promise<void> {
  if (loc.source !== 'manual') return;
  try {
    const data = await api<{ deviceId?: string }>('/api/weather/device-location', {
      method: 'PUT',
      body: JSON.stringify({
        deviceId: getWeatherDeviceId(),
        latitude: loc.latitude,
        longitude: loc.longitude,
        label: loc.label,
      }),
    });
    adoptWeatherDeviceId(data.deviceId);
  } catch {
    /* keep local cache; remote may be offline */
  }
}

async function loadDeviceLocationRemote(): Promise<WeatherSessionLocation | null> {
  try {
    const data = await api<{
      available?: boolean;
      deviceId?: string | null;
      latitude?: number | null;
      longitude?: number | null;
      label?: string | null;
    }>(`/api/weather/device-location?deviceId=${encodeURIComponent(getWeatherDeviceId())}`);
    if (!data.available) return null;
    const latitude = Number(data.latitude);
    const longitude = Number(data.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    adoptWeatherDeviceId(data.deviceId);
    return {
      source: 'manual',
      latitude,
      longitude,
      label: typeof data.label === 'string' && data.label.trim() ? data.label.trim() : 'Custom location',
      updatedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

async function clearDeviceLocationRemote(): Promise<void> {
  try {
    await api(
      `/api/weather/device-location?deviceId=${encodeURIComponent(getWeatherDeviceId())}`,
      { method: 'DELETE' }
    );
  } catch {
    /* ignore */
  }
}

function preferRoamingFallback(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.matchMedia(MOBILE_MQ).matches || 'ontouchstart' in window;
  } catch {
    return false;
  }
}

export function getWeatherLocationPolicy(): WeatherLocationPolicy {
  return resolveWeatherLocationPolicy({
    mode: getDevDebugState().weatherLocationMode,
    connectionType: getBrowserConnectionType(),
    onPrivateLan,
    preferRoamingFallback: preferRoamingFallback(),
  });
}

/** What Auto would pick on this device (ignores Roaming/Stationary debug override). */
export function getWeatherLocationAutoPolicy(): WeatherLocationPolicy {
  return resolveWeatherLocationPolicy({
    mode: 'auto',
    connectionType: getBrowserConnectionType(),
    onPrivateLan,
    preferRoamingFallback: preferRoamingFallback(),
  });
}

export type WeatherLocationPolicySnapshot = {
  mode: WeatherLocationMode;
  /** Effective SoT after debug override. */
  policy: WeatherLocationPolicy;
  /** Auto resolution for this device instance (LAN / connection / viewport). */
  autoPolicy: WeatherLocationPolicy;
  connectionType: ReturnType<typeof getBrowserConnectionType>;
  onPrivateLan: boolean | null;
};

export function getWeatherLocationPolicySnapshot(): WeatherLocationPolicySnapshot {
  const mode = getDevDebugState().weatherLocationMode;
  return {
    mode,
    policy: getWeatherLocationPolicy(),
    autoPolicy: getWeatherLocationAutoPolicy(),
    connectionType: getBrowserConnectionType(),
    onPrivateLan,
  };
}

/** Live policy for debug UI — refreshes private-LAN hint when subscribed. */
export function useWeatherLocationPolicySnapshot(): WeatherLocationPolicySnapshot {
  const [snap, setSnap] = useState(getWeatherLocationPolicySnapshot);
  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (!cancelled) setSnap(getWeatherLocationPolicySnapshot());
    };
    const unsub = subscribeDevDebug(tick);
    void refreshPrivateLanHint().then(tick);
    const id = window.setInterval(tick, 15_000);
    return () => {
      cancelled = true;
      unsub();
      window.clearInterval(id);
    };
  }, []);
  return snap;
}

function parseStored(raw: string | null): WeatherSessionLocation | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<WeatherSessionLocation>;
    const latitude = Number(parsed.latitude);
    const longitude = Number(parsed.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (parsed.source !== 'geo' && parsed.source !== 'manual') return null;
    const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : '';
    const accuracyM = Number(parsed.accuracyM);
    return {
      source: parsed.source,
      latitude,
      longitude,
      label: label || (parsed.source === 'manual' ? 'Custom location' : 'Current location'),
      updatedAt: Number(parsed.updatedAt) || Date.now(),
      accuracyM: Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Wi‑Fi / ethernet / private LAN / kiosk: keep a searched place on this machine.
 * Cellular / roaming keep session-only so GPS can take over next visit.
 */
export function shouldPersistWeatherLocation(
  loc: WeatherSessionLocation | null | undefined,
  policy: WeatherLocationPolicy = getWeatherLocationPolicy()
): boolean {
  if (!loc) return false;
  if (loc.source !== 'manual') return false;
  if (isKioskViewport()) return true;
  if (policy === 'manual-sticky') return true;
  const conn = getBrowserConnectionType();
  if (conn === 'wifi' || conn === 'ethernet') return true;
  if (onPrivateLan === true) return true;
  return false;
}

function readPersisted(): WeatherSessionLocation | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseStored(window.localStorage.getItem(PERSIST_KEY));
  } catch {
    return null;
  }
}

function readStored(): WeatherSessionLocation | null {
  if (typeof window === 'undefined') return null;
  try {
    const session = parseStored(window.sessionStorage.getItem(STORAGE_KEY));
    if (session) return session;
    // Restore last sticky/manual place for this browser on this machine.
    return readPersisted();
  } catch {
    return null;
  }
}

function clearPersisted(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PERSIST_KEY);
  } catch {
    /* ignore */
  }
}

function writeStored(loc: WeatherSessionLocation | null) {
  if (typeof window === 'undefined') return;
  try {
    if (!loc) {
      window.sessionStorage.removeItem(STORAGE_KEY);
      return;
    }
    const raw = JSON.stringify(loc);
    window.sessionStorage.setItem(STORAGE_KEY, raw);
    if (shouldPersistWeatherLocation(loc)) {
      window.localStorage.setItem(PERSIST_KEY, raw);
    } else if (loc.source === 'geo') {
      // GPS is last-used — don't resurrect a prior search on the next boot.
      window.localStorage.removeItem(PERSIST_KEY);
    }
  } catch {
    /* ignore quota / private mode */
  }
}

/** Re-write durable store once LAN/policy is known (e.g. after /client-network). */
function ensureStickyPersist(): void {
  if (!current || !shouldPersistWeatherLocation(current)) return;
  writeStored(current);
}

function setLocation(loc: WeatherSessionLocation | null) {
  writeStored(loc);
  emit(loc);
}

export function getWeatherSessionLocation(): WeatherSessionLocation | null {
  return current;
}

export function weatherLocationQuery(loc: WeatherSessionLocation | null | undefined): string {
  if (!loc) return '';
  return `?${new URLSearchParams({
    lat: String(loc.latitude),
    lon: String(loc.longitude),
  }).toString()}`;
}

export function setManualWeatherLocation(input: {
  latitude: number;
  longitude: number;
  label: string;
}): void {
  setGeoStatus('idle', '');
  const loc: WeatherSessionLocation = {
    source: 'manual',
    latitude: input.latitude,
    longitude: input.longitude,
    label: input.label.trim() || 'Custom location',
    updatedAt: Date.now(),
  };
  setLocation(loc);
  // Local cache (best-effort) + durable server row (device id + IP).
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PERSIST_KEY, JSON.stringify(loc));
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(loc));
    } catch {
      /* ignore */
    }
  }
  void saveDeviceLocationRemote(loc);
}

export function clearWeatherLocationOverride(): void {
  clearPersisted();
  setLocation(null);
  void clearDeviceLocationRemote();
}

function haversineM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(bLat - aLat);
  const dLon = toRad(bLon - aLon);
  const lat1 = toRad(aLat);
  const lat2 = toRad(bLat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function shouldReplaceGeoFix(
  prev: WeatherSessionLocation,
  latitude: number,
  longitude: number,
  accuracyM: number | undefined,
  force: boolean
): boolean {
  if (force) return true;
  if (prev.source !== 'geo') return true;
  const prevAcc = prev.accuracyM;
  const nextAcc = accuracyM;
  const movedM = haversineM(prev.latitude, prev.longitude, latitude, longitude);
  if (prevAcc != null && prevAcc <= MAX_BG_UPDATE_ACCURACY_M && nextAcc == null) return false;
  if (prevAcc != null && nextAcc != null) {
    if (nextAcc > prevAcc / GEO_IMPROVE_RATIO) return false;
    if (nextAcc > MAX_BG_UPDATE_ACCURACY_M && movedM > Math.max(prevAcc * 2, 750)) return false;
  }
  if (prevAcc != null && prevAcc <= 200 && movedM > 1500 && (nextAcc == null || nextAcc > prevAcc)) {
    return false;
  }
  return true;
}

/**
 * Commit raw device lat/lon. First fix and force always write finite coords.
 * Background updates may skip looser samples; never reject solely for "coarse" km.
 */
function applyGeoPosition(coords: GeolocationCoordinates, force = false): boolean {
  const latitude = coords.latitude;
  const longitude = coords.longitude;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;

  // Manual sticky on private LAN / wifi: background geo must not overwrite.
  if (current?.source === 'manual' && !force) {
    if (getWeatherLocationPolicy() === 'manual-sticky') return false;
  }

  const accuracyM =
    typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy) && coords.accuracy > 0
      ? coords.accuracy
      : undefined;

  const prev = current;
  const bootstrapping = !prev || prev.source !== 'geo';

  // Background refine of an existing geo fix: prefer tighter samples only.
  if (!force && !bootstrapping && prev?.source === 'geo') {
    if (!shouldReplaceGeoFix(prev, latitude, longitude, accuracyM, false)) {
      return false;
    }
    const movedM = haversineM(prev.latitude, prev.longitude, latitude, longitude);
    if (movedM < 40) {
      const prevAcc = prev.accuracyM;
      setLocation({
        ...prev,
        accuracyM:
          accuracyM != null && prevAcc != null
            ? Math.min(prevAcc, accuracyM)
            : (accuracyM ?? prevAcc),
        updatedAt: Date.now(),
      });
      return false;
    }
  }

  const keepLabel =
    prev?.source === 'geo' &&
    Boolean(prev.label) &&
    prev.label !== 'Current location' &&
    !prev.label.startsWith('Approximate') &&
    haversineM(prev.latitude, prev.longitude, latitude, longitude) < 400;

  setLocation({
    source: 'geo',
    latitude,
    longitude,
    label: keepLabel ? prev!.label : 'Current location',
    updatedAt: Date.now(),
    accuracyM,
  });
  // Explicit "Use my location" (or any geo that replaces a search) must clear the
  // sticky server/search row — otherwise refresh resurrects the last search.
  if (force || prev?.source === 'manual') {
    clearPersisted();
    void clearDeviceLocationRemote();
  }
  if (!keepLabel) void resolveGeoLabel(latitude, longitude);
  return true;
}

async function resolveGeoLabel(latitude: number, longitude: number) {
  try {
    const data = await api<{ label?: string | null }>(
      `/api/weather/geocode/reverse?lat=${encodeURIComponent(String(latitude))}&lon=${encodeURIComponent(String(longitude))}`
    );
    const label = typeof data.label === 'string' ? data.label.trim() : '';
    if (!label || current?.source !== 'geo') return;
    if (
      Math.abs(current.latitude - latitude) > 0.01 ||
      Math.abs(current.longitude - longitude) > 0.01
    ) {
      return;
    }
    setLocation({ ...current, label, updatedAt: Date.now() });
  } catch {
    /* keep placeholder — coords remain source of truth */
  }
}

export async function reverseWeatherPlaceLabel(
  latitude: number,
  longitude: number
): Promise<string | null> {
  try {
    const data = await api<{ label?: string | null }>(
      `/api/weather/geocode/reverse?lat=${encodeURIComponent(String(latitude))}&lon=${encodeURIComponent(String(longitude))}`
    );
    const label = typeof data.label === 'string' ? data.label.trim() : '';
    return label || null;
  } catch {
    return null;
  }
}

async function refreshPrivateLanHint(): Promise<void> {
  try {
    const data = await api<{ onPrivateLan?: boolean }>('/api/weather/client-network');
    onPrivateLan = typeof data.onPrivateLan === 'boolean' ? data.onPrivateLan : null;
  } catch {
    onPrivateLan = null;
  }
}

/** Refresh private-LAN hint for non-weather consumers (e.g. Now Playing remote gate). */
export async function refreshClientNetworkHint(): Promise<void> {
  await refreshPrivateLanHint();
}

export function getClientOnPrivateLan(): boolean | null {
  return onPrivateLan;
}

function sampleAndCommit(
  force: boolean,
  gen: number,
  interactive: boolean
): Promise<GeolocationCoordinates | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve(null);
      return;
    }

    const alive = () => gen === geoGen;
    let best: GeolocationCoordinates | null = null;
    let settled = false;

    const finish = (result: GeolocationCoordinates | null) => {
      if (settled) return;
      settled = true;
      clearActiveWatch();
      resolve(result);
    };

    const onSample = (coords: GeolocationCoordinates) => {
      if (!alive()) {
        finish(null);
        return;
      }
      const acc = coords.accuracy;
      const bestAcc = best?.accuracy;
      const better =
        !best ||
        (typeof acc === 'number' &&
          Number.isFinite(acc) &&
          (typeof bestAcc !== 'number' ||
            !Number.isFinite(bestAcc) ||
            acc < bestAcc * GEO_IMPROVE_RATIO));
      if (!better) return;

      best = coords;
      applyGeoPosition(coords, force);
      // Do not thrash locating labels with ±Xm updates — stay on the initial message.
      if (typeof acc === 'number' && Number.isFinite(acc) && acc <= GOOD_ENOUGH_M) {
        finish(best);
      }
    };

    const opts: PositionOptions = {
      enableHighAccuracy: true,
      maximumAge: force ? 30_000 : 60_000,
      timeout: force ? 20_000 : 12_000,
    };

    // Background / silent: one shot only — no watchPosition churn.
    if (!interactive) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (!alive()) {
            finish(null);
            return;
          }
          onSample(pos.coords);
          if (!settled) {
            navigator.geolocation.getCurrentPosition(
              (p) => {
                if (!alive()) {
                  finish(null);
                  return;
                }
                onSample(p.coords);
                finish(best);
              },
              () => finish(best),
              { enableHighAccuracy: false, maximumAge: 120_000, timeout: 8_000 }
            );
          }
        },
        () => {
          if (!alive()) {
            finish(null);
            return;
          }
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (!alive()) {
                finish(null);
                return;
              }
              onSample(pos.coords);
              finish(best);
            },
            () => finish(best),
            { enableHighAccuracy: false, maximumAge: 120_000, timeout: 8_000 }
          );
        },
        opts
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!alive()) {
          finish(null);
          return;
        }
        onSample(pos.coords);
        if (settled) return;
        const watchMs = force ? 6_000 : 4_000;
        const timer = window.setTimeout(() => finish(best), watchMs);
        activeWatchId = navigator.geolocation.watchPosition(
          (p) => {
            onSample(p.coords);
            if (settled) window.clearTimeout(timer);
          },
          () => {
            window.clearTimeout(timer);
            finish(best);
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout: watchMs + 2_000 }
        );
      },
      () => {
        if (!alive()) {
          finish(null);
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (!alive()) {
              finish(null);
              return;
            }
            onSample(pos.coords);
            finish(best);
          },
          () => finish(best),
          { enableHighAccuracy: false, maximumAge: 60_000, timeout: 10_000 }
        );
      },
      opts
    );
  });
}

export function refreshGeolocation(force = false): Promise<WeatherSessionLocation | null> {
  if (typeof window === 'undefined' || !navigator.geolocation) {
    if (force) {
      setGeoStatus(
        'failed',
        'Location isn’t available in this browser. Search a city, ZIP, or street address.'
      );
    }
    return Promise.resolve(current);
  }
  if (current?.source === 'manual' && !force && getWeatherLocationPolicy() === 'manual-sticky') {
    return Promise.resolve(current);
  }
  if (geoInFlight && !force) return Promise.resolve(current);

  const gen = ++geoGen;
  clearActiveWatch();
  geoInFlight = true;

  // Loader only for explicit locate, or the first fix when we have nowhere yet.
  // Background interval / refine checks stay silent so forecast UI is not masked.
  const interactive = force || !current;
  if (interactive) {
    setGeoStatus('locating', force ? 'Getting location…' : 'Finding location…');
  }

  return sampleAndCommit(force, gen, interactive)
    .then((coords) => {
      if (gen !== geoGen) return current;
      // Always end-apply best sample so coords are never discarded.
      if (coords) applyGeoPosition(coords, force);
      if (current?.source === 'geo') {
        if (interactive) {
          const coarse =
            current.accuracyM != null && current.accuracyM > MAX_BG_UPDATE_ACCURACY_M;
          setGeoStatus(
            'idle',
            coarse && current.accuracyM != null
              ? `Location ${formatAccuracyLabel(current.accuracyM)} (device). Search to override.`
              : ''
          );
        }
        return current;
      }
      if (force) {
        setGeoStatus(
          'failed',
          isKioskViewport()
            ? 'This display has no GPS. Search a city, ZIP, or street address instead.'
            : 'Couldn’t read a location from this device. Search a city, ZIP, or street address instead.'
        );
      } else if (interactive) {
        setGeoStatus('idle', '');
      }
      return current;
    })
    .finally(() => {
      if (gen === geoGen) geoInFlight = false;
    });
}

function ensureGeoLoop() {
  if (typeof window === 'undefined' || geoTimer != null) return;
  geoTimer = window.setInterval(() => {
    // Pi / kiosk Chromium has no GPS and Debian builds rarely resolve network geo.
    if (isKioskViewport()) return;
    if (current?.source === 'manual' && getWeatherLocationPolicy() === 'manual-sticky') return;
    void refreshGeolocation(false);
  }, GEO_REFRESH_MS);
}

export function startWeatherLocationSession(): void {
  if (typeof window === 'undefined' || started) return;
  started = true;
  const stored = readStored();
  if (stored) emit(stored);
  else writeStored(null);
  ensureGeoLoop();
  subscribeDevDebug(() => {
    /* policy reads live from getDevDebugState */
  });
  afterPaintThenIdle(() => {
    void (async () => {
      await refreshPrivateLanHint();
      // Remote sticky row fills an empty session only — never overwrite the
      // last-used geo/search already restored from sessionStorage.
      if (!current) {
        const remote = await loadDeviceLocationRemote();
        if (remote) setLocation(remote);
      } else if (current.source === 'manual') {
        ensureStickyPersist();
        void saveDeviceLocationRemote(current);
      }
      ensureStickyPersist();
      // Kiosk: client lat/lon come from a searched place (persisted), not GPS.
      if (isKioskViewport()) {
        if (!current) {
          setGeoStatus('idle', 'Search a city, ZIP, or address — this display has no GPS.');
        }
        return;
      }
      if (current?.source === 'manual' && getWeatherLocationPolicy() === 'manual-sticky') return;
      try {
        const perm = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
        if (
          current?.source === 'geo' &&
          current.accuracyM != null &&
          current.accuracyM <= MAX_BG_UPDATE_ACCURACY_M
        ) {
          return;
        }
        if (perm?.state === 'granted') {
          void refreshGeolocation(false);
          return;
        }
        if (!current && perm?.state !== 'denied') {
          void refreshGeolocation(false);
        }
      } catch {
        if (!current) void refreshGeolocation(false);
      }
    })();
  });
}

export function subscribeWeatherSessionLocation(
  listener: (loc: WeatherSessionLocation | null) => void
): () => void {
  LISTENERS.add(listener);
  listener(current);
  startWeatherLocationSession();
  return () => {
    LISTENERS.delete(listener);
  };
}

export function subscribeWeatherGeoStatus(
  listener: (status: WeatherGeoStatus) => void
): () => void {
  GEO_LISTENERS.add(listener);
  listener(geoStatus);
  return () => {
    GEO_LISTENERS.delete(listener);
  };
}

export function useWeatherSessionLocation(): WeatherSessionLocation | null {
  const [loc, setLoc] = useState<WeatherSessionLocation | null>(current);
  useEffect(() => subscribeWeatherSessionLocation(setLoc), []);
  return loc;
}

export function useWeatherGeoStatus(): WeatherGeoStatus {
  const [status, setStatus] = useState<WeatherGeoStatus>(geoStatus);
  useEffect(() => subscribeWeatherGeoStatus(setStatus), []);
  return status;
}

export function clearWeatherGeoFailure(): void {
  if (geoStatus.phase === 'failed') setGeoStatus('idle', '');
}
