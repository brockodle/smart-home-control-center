/** Map Open-Meteo WMO codes + temperature into a cozy cabin atmosphere. */

export type WeatherPrimary =
  | 'clear'
  | 'cloudy'
  | 'rain'
  | 'snow'
  | 'fog'
  | 'storm'
  | 'hot'
  | 'cold';

export type WeatherAtmosphereInput = {
  temperature: number;
  unit: 'F' | 'C';
  conditionCode: number;
  windSpeed?: number | null;
  humidity?: number | null;
  /** When true, clear/hot/cold skies show the moon instead of the sun. */
  isNight?: boolean;
};

export type WeatherAtmosphere = {
  primary: WeatherPrimary;
  /** Visual strength of condition FX (0–1). */
  intensity: number;
  /** Temperature warmth curve (0 cool … 1 hot). */
  warmth: number;
  /** Precipitation density (0–1). */
  precip: number;
  /** Relative wind for drift (0–1). */
  wind: number;
  /** After sunset / before sunrise — celestial body is the moon. */
  isNight: boolean;
  palette: {
    sky0: string;
    sky1: string;
    accent: string;
    fog: string;
  };
  cssVars: Record<string, string>;
};

function toFahrenheit(temp: number, unit: 'F' | 'C'): number {
  return unit === 'C' ? (temp * 9) / 5 + 32 : temp;
}

/** Smoothstep warmth: cool below ~55°F, hot above ~85°F. */
export function warmthFromTempF(tempF: number): number {
  const t = (tempF - 45) / 50;
  return Math.min(1, Math.max(0, t));
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function mixHex(a: string, b: string, t: number): string {
  const parse = (h: string) => {
    const n = h.replace('#', '');
    return [
      parseInt(n.slice(0, 2), 16),
      parseInt(n.slice(2, 4), 16),
      parseInt(n.slice(4, 6), 16),
    ] as const;
  };
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(lerpChannel(ar, br, t))}${hex(lerpChannel(ag, bg, t))}${hex(lerpChannel(ab, bb, t))}`;
}

export function primaryFromConditionCode(code: number, warmth: number): WeatherPrimary {
  if (code >= 95) return 'storm';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return 'snow';
  if (
    (code >= 51 && code <= 67) ||
    (code >= 80 && code <= 82)
  ) {
    return 'rain';
  }
  if (code === 3) return 'cloudy';
  if (code === 1 || code === 2) return warmth > 0.72 ? 'hot' : 'cloudy';
  if (code === 0) {
    if (warmth > 0.78) return 'hot';
    if (warmth < 0.22) return 'cold';
    return 'clear';
  }
  if (warmth > 0.82) return 'hot';
  if (warmth < 0.18) return 'cold';
  return 'cloudy';
}

function intensityFor(code: number, primary: WeatherPrimary): number {
  if (primary === 'storm') return 0.95;
  if (code >= 65 && code <= 67) return 0.85;
  if (code >= 80 && code <= 82) return 0.75;
  if (code >= 61 && code <= 63) return 0.65;
  if (code >= 51 && code <= 55) return 0.28;
  if (primary === 'snow') return code >= 75 ? 0.85 : 0.55;
  if (primary === 'fog') return 0.7;
  if (primary === 'cloudy') return code === 3 ? 0.55 : 0.35;
  if (primary === 'hot' || primary === 'cold') return 0.45;
  return 0.25;
}

function precipFor(code: number, primary: WeatherPrimary): number {
  if (primary === 'storm') return 0.9;
  if (primary === 'rain') {
    if (code >= 65) return 0.9;
    if (code >= 61) return 0.7;
    if (code >= 80) return 0.75;
    // Drizzle / light (51–55)
    if (code >= 51 && code <= 55) return 0.22;
    return 0.45;
  }
  if (primary === 'snow') return code >= 75 ? 0.85 : 0.5;
  return 0;
}

function buildPalette(
  primary: WeatherPrimary,
  warmth: number,
  precip: number,
  isNight = false
): WeatherAtmosphere['palette'] {
  // Cabin base: deep wood → parchment gold
  const coolSky0 = '#1a2433';
  const coolSky1 = '#3d4f66';
  const warmSky0 = '#3a2214';
  const warmSky1 = '#8a5a2b';
  const hotSky0 = '#4a1f12';
  const hotSky1 = '#c4782a';
  const rainSky0 = '#1c242c';
  const rainSky1 = '#4a5a68';
  const snowSky0 = '#1e2836';
  const snowSky1 = '#8fa3b8';
  const stormSky0 = '#141820';
  const stormSky1 = '#3a4555';
  const fogSky0 = '#2a2a28';
  const fogSky1 = '#6a655c';
  const nightSky0 = '#070b16';
  const nightSky1 = '#1a2740';

  let sky0 = mixHex(coolSky0, warmSky0, warmth);
  let sky1 = mixHex(coolSky1, warmSky1, warmth);
  let accent = mixHex('#7aa0c4', '#d4af37', warmth);
  let fog = `rgba(240, 230, 210, ${0.08 + warmth * 0.06})`;

  if (primary === 'hot') {
    sky0 = mixHex(warmSky0, hotSky0, 0.65);
    sky1 = mixHex(warmSky1, hotSky1, 0.75);
    accent = '#e8b060';
    fog = 'rgba(255, 200, 120, 0.12)';
  } else if (primary === 'cold') {
    sky0 = coolSky0;
    sky1 = '#4a6280';
    accent = '#a8c4e0';
    fog = 'rgba(180, 210, 240, 0.1)';
  } else if (primary === 'rain') {
    // Warm rain keeps amber undertone; cool rain goes teal-slate
    const tropical = warmth > 0.55;
    sky0 = tropical ? mixHex(rainSky0, '#243028', 0.4) : rainSky0;
    sky1 = tropical ? mixHex(rainSky1, '#5a7868', 0.35) : rainSky1;
    accent = tropical ? '#c4a35a' : '#8aa4b8';
    fog = tropical
      ? `rgba(120, 180, 150, ${0.1 + precip * 0.08})`
      : `rgba(160, 180, 200, ${0.12 + precip * 0.1})`;
  } else if (primary === 'snow') {
    sky0 = snowSky0;
    sky1 = snowSky1;
    accent = '#d0dce8';
    fog = 'rgba(220, 230, 245, 0.18)';
  } else if (primary === 'storm') {
    sky0 = stormSky0;
    sky1 = stormSky1;
    accent = '#9aa8bc';
    fog = 'rgba(100, 110, 130, 0.2)';
  } else if (primary === 'fog') {
    sky0 = fogSky0;
    sky1 = fogSky1;
    accent = '#c4b89a';
    fog = 'rgba(210, 200, 180, 0.28)';
  } else if (primary === 'cloudy') {
    sky0 = mixHex(sky0, '#2a3038', 0.35);
    sky1 = mixHex(sky1, '#6a7380', 0.4);
    fog = `rgba(200, 195, 185, ${0.1 + precip * 0.05})`;
  } else {
    // clear — lean on warmth mix already set
    fog = warmth > 0.6 ? 'rgba(255, 220, 160, 0.08)' : 'rgba(200, 220, 255, 0.06)';
  }

  // Night: deepen skies that would show the sun/moon (clear / hot / cold).
  if (isNight && (primary === 'clear' || primary === 'hot' || primary === 'cold')) {
    sky0 = mixHex(sky0, nightSky0, 0.82);
    sky1 = mixHex(sky1, nightSky1, 0.7);
    accent = mixHex(accent, '#c8d4f0', 0.55);
    fog = 'rgba(160, 180, 230, 0.08)';
  } else if (isNight) {
    sky0 = mixHex(sky0, nightSky0, 0.45);
    sky1 = mixHex(sky1, nightSky1, 0.35);
  }

  return { sky0, sky1, accent, fog };
}

/**
 * Night when after sunset / before sunrise.
 * Prefers sunrise/sunset ISO from Open-Meteo; falls back to `isDay` flag, then clock.
 */
export function resolveIsNight(opts: {
  sunrise?: string | null;
  sunset?: string | null;
  isDay?: boolean | null;
  now?: Date;
}): boolean {
  const now = opts.now ?? new Date();
  const riseIso = opts.sunrise?.trim() || '';
  const setIso = opts.sunset?.trim() || '';
  if (riseIso && setIso) {
    const rise = new Date(riseIso).getTime();
    const set = new Date(setIso).getTime();
    const t = now.getTime();
    if (Number.isFinite(rise) && Number.isFinite(set)) {
      // Day = [sunrise, sunset)
      return !(t >= rise && t < set);
    }
  }
  if (typeof opts.isDay === 'boolean') return !opts.isDay;
  const h = now.getHours();
  return h >= 20 || h < 6;
}

export function resolveWeatherAtmosphere(input: WeatherAtmosphereInput): WeatherAtmosphere {
  const tempF = toFahrenheit(input.temperature, input.unit);
  const warmth = warmthFromTempF(tempF);
  const primary = primaryFromConditionCode(input.conditionCode, warmth);
  const intensity = intensityFor(input.conditionCode, primary);
  const precip = precipFor(input.conditionCode, primary);
  const windRaw = typeof input.windSpeed === 'number' ? input.windSpeed : 0;
  const wind = Math.min(1, Math.max(0, windRaw / 25));
  const isNight = Boolean(input.isNight);
  const palette = buildPalette(primary, warmth, precip, isNight);

  const cssVars: Record<string, string> = {
    '--wx-sky-0': palette.sky0,
    '--wx-sky-1': palette.sky1,
    '--wx-accent': palette.accent,
    '--wx-fog': palette.fog,
    '--wx-warmth': String(warmth),
    '--wx-intensity': String(intensity),
    '--wx-precip': String(precip),
    '--wx-night': isNight ? '1' : '0',
  };

  return {
    primary,
    intensity,
    warmth,
    precip,
    wind,
    isNight,
    palette,
    cssVars,
  };
}

export function atmosphereCssVars(atmos: WeatherAtmosphere): Record<string, string> {
  return atmos.cssVars;
}

/** Mid-day temp band for forecast day tiles (hub-like color themes). */
export type DayTempBand = 'cold' | 'cool' | 'mild' | 'warm' | 'hot';

export function dayTempBandFromMidF(midF: number): DayTempBand {
  if (midF < 40) return 'cold';
  if (midF < 55) return 'cool';
  if (midF < 68) return 'mild';
  if (midF < 82) return 'warm';
  return 'hot';
}

export function dayTempBandFromHiLo(
  tempMax: number,
  tempMin: number,
  unit: 'F' | 'C' = 'F'
): DayTempBand {
  const mid = (tempMax + tempMin) / 2;
  return dayTempBandFromMidF(toFahrenheit(mid, unit));
}

/** Continuous cabin tile theme across ~25°F (cold) → ~95°F (hot). */
export type DayTempTheme = {
  accent: string;
  deep: string;
  mid: string;
  lift: string;
  /** 0 = cold end, 1 = hot end */
  t: number;
};

function lerpByte(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function lerpHex(a: string, b: string, t: number): string {
  const parse = (h: string) => {
    const n = h.replace('#', '');
    return [parseInt(n.slice(0, 2), 16), parseInt(n.slice(2, 4), 16), parseInt(n.slice(4, 6), 16)] as const;
  };
  const [ar, ag, ab] = parse(a);
  const [br, bg, bb] = parse(b);
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${hex(lerpByte(ar, br, t))}${hex(lerpByte(ag, bg, t))}${hex(lerpByte(ab, bb, t))}`;
}

export function dayTempThemeFromMidF(midF: number): DayTempTheme {
  const t = Math.min(1, Math.max(0, (midF - 25) / 70));
  // Cold steel → parchment gold → hearth ember
  const cold = { accent: '#7eb6d8', deep: '#0a1218', mid: '#142030', lift: '#1e3450' };
  const mild = { accent: '#c8b070', deep: '#14100c', mid: '#241810', lift: '#3a2a18' };
  const hot = { accent: '#e07040', deep: '#180806', mid: '#30140c', lift: '#582010' };
  if (t < 0.5) {
    const u = t / 0.5;
    return {
      accent: lerpHex(cold.accent, mild.accent, u),
      deep: lerpHex(cold.deep, mild.deep, u),
      mid: lerpHex(cold.mid, mild.mid, u),
      lift: lerpHex(cold.lift, mild.lift, u),
      t,
    };
  }
  const u = (t - 0.5) / 0.5;
  return {
    accent: lerpHex(mild.accent, hot.accent, u),
    deep: lerpHex(mild.deep, hot.deep, u),
    mid: lerpHex(mild.mid, hot.mid, u),
    lift: lerpHex(mild.lift, hot.lift, u),
    t,
  };
}

export function dayTempThemeFromHiLo(
  tempMax: number,
  tempMin: number,
  unit: 'F' | 'C' = 'F'
): DayTempTheme {
  const mid = (tempMax + tempMin) / 2;
  return dayTempThemeFromMidF(toFahrenheit(mid, unit));
}

export function dayTempThemeCssVars(theme: DayTempTheme): Record<string, string> {
  return {
    '--tile-accent': theme.accent,
    '--tile-deep': theme.deep,
    '--tile-mid': theme.mid,
    '--tile-lift': theme.lift,
  };
}
