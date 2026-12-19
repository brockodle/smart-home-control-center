import https from 'node:https';
import { URL } from 'node:url';

const OPEN_METEO_HOST = 'api.open-meteo.com';
const OPEN_METEO_FORECAST = `https://${OPEN_METEO_HOST}/v1/forecast`;
const CACHE_MS = 10 * 60 * 1000;

/**
 * Open-Meteo GeoDNS often returns only the US-West edge (51.81.167.44), which has been
 * intermittently hanging TLS handshakes since ~2026-11-13 (open-meteo/open-meteo#2329).
 * Other Anycast nodes stay healthy — pin retries to them with SNI kept as api.open-meteo.com.
 */
const OPEN_METEO_FALLBACK_IPS = ['167.114.211.86', '157.90.83.168', '51.81.167.44'] as const;
const OPEN_METEO_PRIMARY_MS = 5_000;
const OPEN_METEO_FALLBACK_MS = 8_000;

let preferredOpenMeteoIp: string | null = null;

/** @internal test/helpers — last sticky Open-Meteo IP after a successful fallback fetch. */
export function getPreferredOpenMeteoIpForTests(): string | null {
  return preferredOpenMeteoIp;
}

/** @internal test/helpers */
export function resetPreferredOpenMeteoIpForTests(): void {
  preferredOpenMeteoIp = null;
}

type OpenMeteoFetchResult = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

function openMeteoResult(status: number, body: string): OpenMeteoFetchResult {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return JSON.parse(body) as unknown;
    },
    async text() {
      return body;
    },
  };
}

/** GET https://api.open-meteo.com/... via a specific A record (TLS SNI + Host preserved). */
export function fetchOpenMeteoViaIp(
  url: string,
  ip: string,
  timeoutMs = OPEN_METEO_FALLBACK_MS
): Promise<OpenMeteoFetchResult> {
  const parsed = new URL(url);
  if (parsed.hostname !== OPEN_METEO_HOST) {
    return Promise.reject(new Error(`expected ${OPEN_METEO_HOST}, got ${parsed.hostname}`));
  }
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: 'https:',
        hostname: ip,
        servername: OPEN_METEO_HOST,
        port: 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: { Host: OPEN_METEO_HOST, Accept: 'application/json' },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          resolve(openMeteoResult(res.statusCode || 0, body));
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Open-Meteo timeout via ${ip}`));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Forecast fetch with short primary attempt, then IP failover for the flaky US-West edge.
 * Sticky-prefers the last successful fallback IP on later calls.
 */
export async function fetchOpenMeteoResilient(
  url: string,
  opts?: { primaryTimeoutMs?: number; fallbackTimeoutMs?: number }
): Promise<OpenMeteoFetchResult> {
  const primaryMs = opts?.primaryTimeoutMs ?? OPEN_METEO_PRIMARY_MS;
  const fallbackMs = opts?.fallbackTimeoutMs ?? OPEN_METEO_FALLBACK_MS;

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(primaryMs) });
    const body = await res.text();
    if (res.ok) return openMeteoResult(res.status, body);
    // Non-OK HTTP from the edge still means the host is reachable — don't burn fallbacks
    // on 4xx validation errors; only fail over on transport/5xx.
    if (res.status < 500) return openMeteoResult(res.status, body);
  } catch {
    /* fall through to IP failover */
  }

  const ips = [
    ...(preferredOpenMeteoIp ? [preferredOpenMeteoIp] : []),
    ...OPEN_METEO_FALLBACK_IPS.filter((ip) => ip !== preferredOpenMeteoIp),
  ];
  let lastErr: unknown = null;
  for (const ip of ips) {
    try {
      const res = await fetchOpenMeteoViaIp(url, ip, fallbackMs);
      if (res.ok) {
        preferredOpenMeteoIp = ip;
        return res;
      }
      if (res.status > 0 && res.status < 500) return res;
      lastErr = new Error(`Open-Meteo HTTP ${res.status} via ${ip}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Open-Meteo unreachable');
}

export type WeatherLocation = {
  latitude: number;
  longitude: number;
  timezone?: string;
  elevation?: number;
};

export type WeatherGeocodeHit = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  countryCode?: string;
  admin1?: string;
  label: string;
};

export type WeatherCurrent = {
  temperature: number;
  apparentTemperature: number | null;
  humidity: number | null;
  windSpeed: number | null;
  unit: 'F' | 'C';
  condition: string;
  conditionCode: number;
  label: string;
  source: 'open-meteo';
  /** Open-Meteo `is_day` for the forecast location (1 = day). */
  isDay: boolean;
  /** Today's sunrise ISO (local forecast TZ), when available. */
  sunrise: string | null;
  /** Today's sunset ISO (local forecast TZ), when available. */
  sunset: string | null;
};

export type DayPrecipKind = 'drizzle' | 'rain' | 'snow' | 'storm' | null;

export type WeatherDaily = {
  date: string;
  tempMax: number;
  tempMin: number;
  precipProbability: number | null;
  /** Daily precipitation sum in inches (Open-Meteo mm → in). */
  precipSumIn: number | null;
  /** Peak 10m wind speed for the day (mph). */
  windSpeedMax: number | null;
  /** Dominant 10m wind direction in degrees (meteorological). */
  windDirDeg: number | null;
  /** Human summary that may combine sky + precip chance (e.g. "Partly cloudy · Chance of rain"). */
  condition: string;
  /** Most severe WMO code of the day (Open-Meteo daily). Useful for FX severity. */
  conditionCode: number;
  /** Dominant daytime sky code (0–3 / fog) for mixed-day glyphs. */
  skyCode: number;
  /** Precip overlay for glyphs when the day is not all precip. */
  precipKind: DayPrecipKind;
};

export type HourlySlice = {
  time: string;
  weatherCode: number;
  precipProbability: number | null;
  temperature: number | null;
  windSpeed: number | null;
};

export type WeatherHourly = HourlySlice;

export type WeatherBundle = {
  location: WeatherLocation;
  current: WeatherCurrent;
  daily: WeatherDaily[];
  hourly: WeatherHourly[];
  fetchedAt: string;
};

type CacheEntry = { at: number; data: WeatherBundle };

/** Per-coordinate forecast cache so multi-user locations don't clobber each other. */
const bundleCache = new Map<string, CacheEntry>();

export function weatherLocationKey(loc: WeatherLocation): string {
  return `${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`;
}

export function parseWeatherCoords(
  latRaw: unknown,
  lonRaw: unknown
): WeatherLocation | null {
  const latitude = Number(latRaw);
  const longitude = Number(lonRaw);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

function formatGeocodeLabel(hit: {
  name?: string;
  admin1?: string;
  country_code?: string;
  country?: string;
}): string {
  const name = (hit.name || '').trim();
  const admin1 = (hit.admin1 || '').trim();
  const country = (hit.country_code || hit.country || '').trim();
  const parts = [name];
  if (admin1 && admin1.toLowerCase() !== name.toLowerCase()) parts.push(admin1);
  if (country && country.toLowerCase() !== admin1.toLowerCase()) parts.push(country);
  return parts.filter(Boolean).join(', ');
}

/** WMO weather interpretation codes (Open-Meteo) — intensity-aware. */
export function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear';
  if (code === 1) return 'Mostly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Foggy';
  if (code === 51) return 'Light drizzle';
  if (code === 53) return 'Drizzle';
  if (code === 55) return 'Heavy drizzle';
  if (code === 56 || code === 57) return 'Freezing drizzle';
  if (code === 61) return 'Light rain';
  if (code === 63) return 'Rain';
  if (code === 65) return 'Heavy rain';
  if (code === 66 || code === 67) return 'Freezing rain';
  if (code === 71) return 'Light snow';
  if (code === 73) return 'Snow';
  if (code === 75 || code === 77) return 'Heavy snow';
  if (code === 80) return 'Light showers';
  if (code === 81) return 'Showers';
  if (code === 82) return 'Heavy showers';
  if (code === 85) return 'Light snow showers';
  if (code === 86) return 'Snow showers';
  if (code === 95) return 'Thunderstorm';
  if (code >= 96 && code <= 99) return 'Thunderstorm with hail';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  return 'Unknown';
}

export function formatWeatherLabel(
  temperature: number,
  unit: 'F' | 'C',
  condition?: string | null
): string {
  const rounded = Math.round(temperature);
  const temp = `${rounded}°${unit}`;
  const c = (condition || '').trim();
  return c ? `${temp} · ${c}` : temp;
}

export function isPrecipCode(code: number): boolean {
  return (
    (code >= 51 && code <= 67) ||
    (code >= 71 && code <= 77) ||
    (code >= 80 && code <= 86) ||
    code >= 95
  );
}

export function isStormCode(code: number): boolean {
  return code >= 95;
}

export function isSnowCode(code: number): boolean {
  return (code >= 71 && code <= 77) || (code >= 85 && code <= 86);
}

export function isDrizzleCode(code: number): boolean {
  return code >= 51 && code <= 57;
}

export function precipKindFromCode(code: number): DayPrecipKind {
  if (isStormCode(code)) return 'storm';
  if (isSnowCode(code)) return 'snow';
  if (isDrizzleCode(code)) return 'drizzle';
  if (isPrecipCode(code)) return 'rain';
  return null;
}

function skyLabel(code: number): string {
  if (code === 0) return 'Sunny';
  if (code === 1) return 'Mostly sunny';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Cloudy';
  if (code === 45 || code === 48) return 'Foggy';
  return weatherCodeLabel(code);
}

function precipChancePhrase(kind: DayPrecipKind, probability: number): string {
  const chance =
    probability >= 70 ? 'Likely' : probability >= 40 ? 'Chance of' : 'Slight chance of';
  if (kind === 'storm') {
    return probability >= 70 ? 'Thunderstorms likely' : 'Chance of storms';
  }
  if (kind === 'snow') return `${chance} snow`;
  if (kind === 'drizzle') return `${chance} drizzle`;
  return `${chance} rain`;
}

function modeCode(codes: number[], fallback: number): number {
  if (!codes.length) return fallback;
  const counts = new Map<number, number>();
  for (const c of codes) counts.set(c, (counts.get(c) || 0) + 1);
  let best = codes[0];
  let bestN = 0;
  for (const [c, n] of counts) {
    if (n > bestN || (n === bestN && c < best)) {
      best = c;
      bestN = n;
    }
  }
  return best;
}

function hourOfIso(iso: string): number {
  // Open-Meteo local times look like 2026-09-02T14:00
  const m = /T(\d{2})/.exec(iso);
  return m ? Number(m[1]) : 12;
}

function dateOfIso(iso: string): string {
  return iso.slice(0, 10);
}

/** Build a mixed-condition day summary from hourly codes + precip probability. */
export function summarizeDayFromHourly(
  date: string,
  hours: HourlySlice[],
  dailySevereCode: number,
  dailyPrecipMax: number | null
): Pick<WeatherDaily, 'condition' | 'conditionCode' | 'skyCode' | 'precipKind' | 'precipProbability'> {
  const dayHours = hours.filter((h) => dateOfIso(h.time) === date);
  const daytime = dayHours.filter((h) => {
    const hr = hourOfIso(h.time);
    return hr >= 7 && hr <= 19;
  });
  const sample = daytime.length ? daytime : dayHours;

  const drySky = sample
    .map((h) => h.weatherCode)
    .filter((c) => c >= 0 && c <= 3);
  const fogHours = sample.filter((h) => h.weatherCode === 45 || h.weatherCode === 48);
  const precipHours = sample.filter((h) => isPrecipCode(h.weatherCode));

  let skyCode = modeCode(drySky, -1);
  if (skyCode < 0) {
    if (fogHours.length > precipHours.length) skyCode = 45;
    else if (precipHours.length) {
      // Infer a sky plate under precip: showers → partly cloudy, steady rain → overcast
      const kinds = precipHours.map((h) => h.weatherCode);
      const showerish = kinds.some((c) => (c >= 80 && c <= 82) || (c >= 85 && c <= 86));
      skyCode = showerish ? 2 : 3;
    } else {
      skyCode = dailySevereCode >= 0 && dailySevereCode <= 3 ? dailySevereCode : 2;
    }
  }

  const maxHourlyProb = sample.reduce((m, h) => {
    const p = h.precipProbability;
    return p != null && p > m ? p : m;
  }, 0);
  const precipProbability =
    dailyPrecipMax != null ? Math.max(dailyPrecipMax, maxHourlyProb) : maxHourlyProb || null;

  let precipKind: DayPrecipKind = null;
  let severePrecip = -1;
  for (const h of precipHours) {
    if (h.weatherCode > severePrecip) severePrecip = h.weatherCode;
  }
  if (severePrecip >= 0) precipKind = precipKindFromCode(severePrecip);
  else if ((precipProbability ?? 0) >= 25) {
    // Ensemble chance without a precip weather_code yet — assume rain unless cold snow day
    precipKind = isSnowCode(dailySevereCode) ? 'snow' : 'rain';
  }

  const precipHourShare = sample.length ? precipHours.length / sample.length : 0;
  const mostlyPrecip = precipHourShare >= 0.45 && precipHours.length >= 3;
  const briefPrecip = precipHours.length > 0 && precipHours.length <= 2 && precipHourShare < 0.25;

  let condition: string;
  if (mostlyPrecip && precipKind) {
    condition = weatherCodeLabel(severePrecip >= 0 ? severePrecip : dailySevereCode);
  } else if (precipKind && (precipProbability ?? 0) >= 25) {
    const sky = skyLabel(skyCode);
    if (briefPrecip && precipKind !== 'storm') {
      const brief =
        precipKind === 'snow'
          ? 'Brief snow'
          : precipKind === 'drizzle'
            ? 'Brief drizzle'
            : 'Brief showers';
      condition = `${sky} · ${brief}`;
    } else {
      condition = `${sky} · ${precipChancePhrase(precipKind, precipProbability ?? 0)}`;
    }
  } else if (fogHours.length && drySky.length === 0) {
    condition = 'Foggy';
  } else {
    condition = skyLabel(skyCode);
  }

  return {
    condition,
    conditionCode: dailySevereCode >= 0 ? dailySevereCode : skyCode,
    skyCode,
    precipKind,
    precipProbability: precipProbability != null ? Math.round(precipProbability) : null,
  };
}

/** Forward geocode via Nominatim (cities, ZIPs, and street addresses). */
export async function geocodeWeatherQuery(
  query: string,
  limit = 6
): Promise<WeatherGeocodeHit[]> {
  const q = query.trim();
  if (!q) return [];
  const count = Math.min(Math.max(Math.floor(limit), 1), 10);
  const params = new URLSearchParams({
    q,
    format: 'json',
    addressdetails: '1',
    limit: String(count),
    // Homelab users are US-based; street names collide worldwide otherwise.
    countrycodes: 'us',
  });
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'rpi_control_center/1.0 (homelab weather)',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as Array<{
      place_id?: number;
      lat?: string;
      lon?: string;
      display_name?: string;
      name?: string;
      type?: string;
      class?: string;
      address?: {
        house_number?: string;
        road?: string;
        neighbourhood?: string;
        suburb?: string;
        city?: string;
        town?: string;
        village?: string;
        municipality?: string;
        county?: string;
        state?: string;
        'ISO3166-2-lvl4'?: string;
        postcode?: string;
        country_code?: string;
      };
    }>;
    if (!Array.isArray(body)) return [];
    const preferCa =
      typeof Intl !== 'undefined' &&
      Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/Los_Angeles';
    const hits: WeatherGeocodeHit[] = [];
    for (const r of body) {
      const latitude = Number(r.lat);
      const longitude = Number(r.lon);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) continue;
      const a = r.address || {};
      const street = [a.house_number, a.road].filter(Boolean).join(' ').trim();
      const locality =
        a.neighbourhood ||
        a.suburb ||
        a.city ||
        a.town ||
        a.village ||
        a.municipality ||
        a.county ||
        '';
      const iso = typeof a['ISO3166-2-lvl4'] === 'string' ? a['ISO3166-2-lvl4'] : '';
      const region = (iso.includes('-') ? iso.split('-').pop() : a.state) || '';
      const name = (street || r.name || locality || q).trim();
      const labelParts = street
        ? [street, locality, region].filter(Boolean)
        : [locality || name, region].filter(Boolean);
      const label = labelParts.join(', ') || (r.display_name || '').split(',').slice(0, 3).join(',').trim();
      hits.push({
        id: typeof r.place_id === 'number' ? r.place_id : hits.length,
        name,
        latitude,
        longitude,
        countryCode: typeof a.country_code === 'string' ? a.country_code.toUpperCase() : 'US',
        admin1: region || undefined,
        label: label || name,
      });
    }
    if (preferCa) {
      hits.sort((a, b) => {
        const aCa = (a.admin1 || '').toUpperCase() === 'CA' ? 0 : 1;
        const bCa = (b.admin1 || '').toUpperCase() === 'CA' ? 0 : 1;
        return aCa - bCa;
      });
    }
    return hits;
  } catch {
    return [];
  }
}

/** Reverse geocode lat/lon to a short place label (Nominatim). */
export async function reverseGeocodeWeather(
  latitude: number,
  longitude: number
): Promise<string | null> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  // zoom 14 ≈ neighbourhood / suburb — much tighter than city-level (10).
  const params = new URLSearchParams({
    lat: String(latitude),
    lon: String(longitude),
    format: 'json',
    zoom: '14',
    addressdetails: '1',
  });
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?${params}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'rpi_control_center/1.0 (homelab weather)',
      },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      name?: string;
      display_name?: string;
      address?: {
        neighbourhood?: string;
        suburb?: string;
        quarter?: string;
        city_district?: string;
        district?: string;
        borough?: string;
        hamlet?: string;
        village?: string;
        town?: string;
        city?: string;
        municipality?: string;
        county?: string;
        state?: string;
        'ISO3166-2-lvl4'?: string;
        state_code?: string;
        country_code?: string;
        postcode?: string;
      };
    };
    const a = body.address || {};
    const local =
      a.neighbourhood ||
      a.suburb ||
      a.quarter ||
      a.hamlet ||
      a.city_district ||
      a.district ||
      a.borough ||
      '';
    const city =
      a.city || a.town || a.village || a.municipality || a.county || body.name || '';
    // Prefer "Canyon Country, Santa Clarita" when suburb ≠ city; else city alone.
    let place = '';
    if (local && city && local.toLowerCase() !== city.toLowerCase()) {
      place = `${local}, ${city}`;
    } else {
      place = local || city;
    }
    const iso = typeof a['ISO3166-2-lvl4'] === 'string' ? a['ISO3166-2-lvl4'] : '';
    const stateFromIso = iso.includes('-') ? iso.split('-').pop() || '' : '';
    const region = (a.state_code || stateFromIso || a.state || '').trim();
    const country = (a.country_code || '').toUpperCase();
    // US: "Place, CA" — drop redundant country. Elsewhere keep country code.
    if (country === 'US' || country === 'USA') {
      const usLabel = [place, region].filter(Boolean).join(', ');
      if (usLabel) return usLabel;
    }
    const label = formatGeocodeLabel({
      name: place,
      admin1: region,
      country_code: country.length === 2 ? country : undefined,
      country: country.length === 2 ? undefined : country,
    });
    if (label) return label;
    const display = (body.display_name || '').split(',').slice(0, 3).join(',').trim();
    return display || null;
  } catch {
    return null;
  }
}

type OpenMeteoResponse = {
  latitude?: number;
  longitude?: number;
  timezone?: string;
  elevation?: number;
  current?: {
    time?: string;
    temperature_2m?: number;
    apparent_temperature?: number;
    relative_humidity_2m?: number;
    weather_code?: number;
    wind_speed_10m?: number;
    is_day?: number;
  };
  hourly?: {
    time?: string[];
    weather_code?: number[];
    precipitation_probability?: number[];
    temperature_2m?: number[];
    wind_speed_10m?: number[];
  };
  daily?: {
    time?: string[];
    weather_code?: number[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    precipitation_probability_max?: number[];
    precipitation_sum?: number[];
    wind_speed_10m_max?: number[];
    wind_direction_10m_dominant?: number[];
    sunrise?: string[];
    sunset?: string[];
  };
};

function numOrNull(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** True when now is between sunrise and sunset (local parse of Open-Meteo ISO). */
export function inferIsDayFromSun(
  sunrise?: string | null,
  sunset?: string | null,
  now = new Date()
): boolean {
  if (!sunrise || !sunset) {
    const h = now.getHours();
    return h >= 6 && h < 20;
  }
  const rise = new Date(sunrise).getTime();
  const set = new Date(sunset).getTime();
  const t = now.getTime();
  if (!Number.isFinite(rise) || !Number.isFinite(set)) {
    const h = now.getHours();
    return h >= 6 && h < 20;
  }
  return t >= rise && t < set;
}

async function fetchFromOpenMeteo(location: WeatherLocation): Promise<WeatherBundle | null> {
  const params = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    current:
      'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day',
    hourly: 'weather_code,precipitation_probability,temperature_2m,wind_speed_10m',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_direction_10m_dominant,sunrise,sunset',
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: 'auto',
    forecast_days: '7',
  });

  try {
    const res = await fetchOpenMeteoResilient(`${OPEN_METEO_FORECAST}?${params}`);
    if (!res.ok) return null;
    const body = (await res.json()) as OpenMeteoResponse;
    const cur = body.current;
    if (!cur || cur.temperature_2m == null) return null;

    const unit: 'F' | 'C' = 'F';
    const conditionCode = cur.weather_code ?? -1;
    const condition = weatherCodeLabel(conditionCode);
    const temperature = Number(cur.temperature_2m);

    const hourly: HourlySlice[] = [];
    const hTimes = body.hourly?.time || [];
    for (let i = 0; i < hTimes.length; i++) {
      const temp = numOrNull(body.hourly?.temperature_2m?.[i]);
      const wind = numOrNull(body.hourly?.wind_speed_10m?.[i]);
      hourly.push({
        time: hTimes[i],
        weatherCode: body.hourly?.weather_code?.[i] ?? -1,
        precipProbability: numOrNull(body.hourly?.precipitation_probability?.[i]),
        temperature: temp != null ? Math.round(temp) : null,
        windSpeed: wind != null ? Math.round(wind) : null,
      });
    }

    const daily: WeatherDaily[] = [];
    const times = body.daily?.time || [];
    for (let i = 0; i < times.length; i++) {
      const code = body.daily?.weather_code?.[i] ?? -1;
      const max = body.daily?.temperature_2m_max?.[i];
      const min = body.daily?.temperature_2m_min?.[i];
      if (max == null || min == null) continue;
      const precipMax = numOrNull(body.daily?.precipitation_probability_max?.[i]);
      const precipMm = numOrNull(body.daily?.precipitation_sum?.[i]);
      const windMax = numOrNull(body.daily?.wind_speed_10m_max?.[i]);
      const windDir = numOrNull(body.daily?.wind_direction_10m_dominant?.[i]);
      const summary = hourly.length
        ? summarizeDayFromHourly(times[i], hourly, code, precipMax)
        : {
            condition: weatherCodeLabel(code),
            conditionCode: code,
            skyCode: code >= 0 && code <= 3 ? code : isPrecipCode(code) ? 3 : 2,
            precipKind: precipKindFromCode(code),
            precipProbability: precipMax,
          };
      daily.push({
        date: times[i],
        tempMax: Math.round(max),
        tempMin: Math.round(min),
        precipProbability: summary.precipProbability,
        precipSumIn:
          precipMm != null ? Math.round((precipMm / 25.4) * 100) / 100 : null,
        windSpeedMax: windMax != null ? Math.round(windMax) : null,
        windDirDeg: windDir != null ? Math.round(windDir) : null,
        condition: summary.condition,
        conditionCode: summary.conditionCode,
        skyCode: summary.skyCode,
        precipKind: summary.precipKind,
      });
    }

    const todayKey =
      typeof cur.time === 'string' && cur.time.length >= 10
        ? cur.time.slice(0, 10)
        : times[0] || '';
    const todayIdx = times.findIndex((d) => d === todayKey);
    const sunIdx = todayIdx >= 0 ? todayIdx : 0;
    const sunrise =
      typeof body.daily?.sunrise?.[sunIdx] === 'string' ? body.daily.sunrise[sunIdx] : null;
    const sunset =
      typeof body.daily?.sunset?.[sunIdx] === 'string' ? body.daily.sunset[sunIdx] : null;
    const isDay =
      typeof cur.is_day === 'number' ? cur.is_day === 1 : inferIsDayFromSun(sunrise, sunset);

    return {
      location: {
        latitude: body.latitude ?? location.latitude,
        longitude: body.longitude ?? location.longitude,
        timezone: body.timezone ?? location.timezone,
        elevation: body.elevation ?? location.elevation,
      },
      current: {
        temperature: Math.round(temperature),
        apparentTemperature: numOrNull(cur.apparent_temperature),
        humidity: numOrNull(cur.relative_humidity_2m),
        windSpeed: numOrNull(cur.wind_speed_10m),
        unit,
        condition,
        conditionCode,
        label: formatWeatherLabel(temperature, unit, condition),
        source: 'open-meteo',
        isDay,
        sunrise,
        sunset,
      },
      daily,
      hourly,
      fetchedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/** Cached Open-Meteo forecast bundle (current + 7-day daily). Requires client lat/lon. */
export async function getWeatherBundle(
  force = false,
  location?: WeatherLocation | null
): Promise<WeatherBundle | null> {
  const now = Date.now();
  if (!location) return null;

  const key = weatherLocationKey(location);
  const hit = bundleCache.get(key);
  if (!force && hit && now - hit.at < CACHE_MS) {
    return hit.data;
  }

  const data = await fetchFromOpenMeteo(location);
  if (data) bundleCache.set(key, { at: now, data });
  return data;
}

/** Compact snapshot for header / legacy callers. Requires client lat/lon. */
export async function getLocalWeather(
  location?: WeatherLocation | null
): Promise<{
  temperature: number;
  unit: 'F' | 'C';
  label: string;
  condition: string;
  conditionCode: number;
  source: 'open-meteo';
  isDay: boolean;
  sunrise: string | null;
  sunset: string | null;
} | null> {
  const bundle = await getWeatherBundle(false, location);
  if (!bundle) return null;
  const { current } = bundle;
  return {
    temperature: current.temperature,
    unit: current.unit,
    label: current.label,
    condition: current.condition,
    conditionCode: current.conditionCode,
    source: current.source,
    isDay: current.isDay,
    sunrise: current.sunrise,
    sunset: current.sunset,
  };
}
