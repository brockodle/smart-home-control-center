import { withAppBase } from './appBase';
import { yieldToMain } from './scheduleUi';
import { TtlLruCache } from './ttlLruCache';

export type PosterTheme = {
  bg: string;
  accent: string;
  accentDeep: string;
  header: string;
  subhead: string;
  text: string;
  btnText: string;
  /** Logo-derived themes set this so UI can tweak drop-shadows / contrast. */
  surface?: 'light' | 'dark';
};

type Rgb = { r: number; g: number; b: number };

function clamp(n: number, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}`;
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  };
}

function luminance({ r, g, b }: Rgb) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function saturation({ r, g, b }: Rgb) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  if (max === min) return 0;
  const l = (max + min) / 2;
  const d = max - min;
  return l > 0.5 ? d / (2 - max - min) : d / (max + min);
}

/** Prefer saturated mid-tones for accents; ignore near-black / near-white. */
function scorePixel(c: Rgb) {
  const lum = luminance(c);
  const sat = saturation(c);
  if (lum < 0.08 || lum > 0.92) return 0;
  if (sat < 0.12) return lum * 0.05;
  return sat * 1.6 + (1 - Math.abs(lum - 0.45)) * 0.6;
}

function quantize(c: Rgb, step = 24): string {
  return `${Math.round(c.r / step) * step},${Math.round(c.g / step) * step},${Math.round(c.b / step) * step}`;
}

function parseBucket(key: string): Rgb {
  const [r, g, b] = key.split(',').map(Number);
  return { r, g, b };
}

type SampleResult = {
  accent: Rgb | null;
  meanInk: Rgb | null;
  inkLuminance: number;
  opaqueCount: number;
};

function sampleImageColors(data: Uint8ClampedArray): SampleResult {
  const buckets = new Map<string, { count: number; score: number; rgb: Rgb }>();
  let accent: Rgb | null = null;
  let bestScore = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLum = 0;
  let opaqueCount = 0;

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 200) continue;
    const rgb = { r: data[i], g: data[i + 1], b: data[i + 2] };
    opaqueCount += 1;
    sumR += rgb.r;
    sumG += rgb.g;
    sumB += rgb.b;
    sumLum += luminance(rgb);

    const s = scorePixel(rgb);
    if (s <= 0) continue;
    const key = quantize(rgb);
    const prev = buckets.get(key);
    if (prev) {
      prev.count += 1;
      prev.score += s;
    } else {
      buckets.set(key, { count: 1, score: s, rgb });
    }
    if (s > bestScore) {
      bestScore = s;
      accent = rgb;
    }
  }

  let bucketBest: { score: number; rgb: Rgb } | null = null;
  for (const [key, val] of buckets) {
    const weighted = val.score * Math.log2(val.count + 1);
    if (!bucketBest || weighted > bucketBest.score) {
      bucketBest = { score: weighted, rgb: parseBucket(key) };
    }
  }
  if (bucketBest) accent = bucketBest.rgb;

  if (!opaqueCount) {
    return { accent: null, meanInk: null, inkLuminance: 0.5, opaqueCount: 0 };
  }

  return {
    accent,
    meanInk: {
      r: sumR / opaqueCount,
      g: sumG / opaqueCount,
      b: sumB / opaqueCount,
    },
    inkLuminance: sumLum / opaqueCount,
    opaqueCount,
  };
}

function buildDarkTheme(accent: Rgb, opts?: { forLogo?: boolean }): PosterTheme {
  // Up Next poster path; logo dark themes nudge a touch warmer / slightly lifted.
  const baseMix = opts?.forLogo ? { r: 10, g: 11, b: 16 } : { r: 8, g: 10, b: 16 };
  const lift = opts?.forLogo ? { r: 16, g: 15, b: 20 } : { r: 12, g: 14, b: 20 };
  const darkBg = mix(accent, baseMix, opts?.forLogo ? 0.78 : 0.82);
  const bg = mix(darkBg, lift, opts?.forLogo ? 0.28 : 0.35);
  const accentLite = mix(accent, { r: 255, g: 255, b: 255 }, opts?.forLogo ? 0.24 : 0.28);
  const accentDeep = mix(accent, { r: 20, g: 24, b: 36 }, opts?.forLogo ? 0.3 : 0.25);
  const btnText = luminance(accentLite) > 0.55 ? { r: 18, g: 22, b: 28 } : { r: 245, g: 248, b: 255 };

  return {
    bg: rgbToHex(bg),
    accent: rgbToHex(accentLite),
    accentDeep: rgbToHex(accentDeep),
    header: '#ffffff',
    subhead: opts?.forLogo ? '#c5ccd8' : '#a8b0bc',
    text: opts?.forLogo ? '#e2e7ef' : '#c8d0dc',
    btnText: rgbToHex(btnText),
    surface: 'dark',
  };
}

function buildLightTheme(accent: Rgb): PosterTheme {
  const parchment = { r: 236, g: 226, b: 204 };
  const bg = mix(parchment, accent, 0.1);
  const accentDeep = mix(accent, { r: 40, g: 32, b: 24 }, 0.35);
  // Prefer a punchy mid accent on light fields; lift pure black ink slightly.
  const accentBtn =
    luminance(accent) < 0.18
      ? mix(accent, { r: 90, g: 70, b: 45 }, 0.55)
      : mix(accent, { r: 30, g: 24, b: 18 }, 0.15);
  const btnText = luminance(accentBtn) > 0.55 ? { r: 28, g: 22, b: 16 } : { r: 250, g: 246, b: 236 };

  return {
    bg: rgbToHex(bg),
    accent: rgbToHex(accentBtn),
    accentDeep: rgbToHex(accentDeep),
    header: '#2a1f15',
    subhead: '#6b5a48',
    text: '#3d3228',
    btnText: rgbToHex(btnText),
    surface: 'light',
  };
}

/** Only largely-dark logos get a light field; everything else stays dark (Up Next-like). */
const LOGO_LIGHT_SURFACE_MAX_LUM = 0.28;

function themeFromLogoSample(sample: SampleResult): PosterTheme | null {
  if (!sample.opaqueCount || !sample.meanInk) return null;

  const useLight = sample.inkLuminance < LOGO_LIGHT_SURFACE_MAX_LUM;
  const accent =
    sample.accent ||
    (useLight
      ? mix(sample.meanInk, { r: 70, g: 55, b: 40 }, 0.35)
      : mix(sample.meanInk, { r: 180, g: 170, b: 155 }, 0.22));

  if (useLight) {
    return buildLightTheme(accent);
  }
  return buildDarkTheme(accent, { forLogo: true });
}

async function readImageData(url: string, width = 40): Promise<ImageData | null> {
  const img = await loadImage(url);
  const w = width;
  const h = Math.max(1, Math.round((img.naturalHeight / img.naturalWidth) * w));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  // getImageData + sampling can hitch selection; yield first when possible.
  await yieldToMain(48);
  return ctx.getImageData(0, 0, w, h);
}

/**
 * Sample a poster URL and build a content-pane theme.
 * Uses a downscaled canvas; requires CORS-friendly images (TMDB is).
 */
const THEME_CACHE_MAX = 96;
const themeCache = new TtlLruCache<PosterTheme | null>({ maxEntries: THEME_CACHE_MAX });
const themeInflight = new Map<string, Promise<PosterTheme | null>>();

export async function themeFromPoster(url: string): Promise<PosterTheme | null> {
  if (themeCache.has(url)) return themeCache.get(url)!;
  const pending = themeInflight.get(url);
  if (pending) return pending;

  const work = (async (): Promise<PosterTheme | null> => {
    try {
      const imageData = await readImageData(url);
      if (!imageData) return null;
      const sample = sampleImageColors(imageData.data);
      if (!sample.accent) return null;
      const { surface: _surface, ...theme } = buildDarkTheme(sample.accent);
      return theme;
    } catch {
      return null;
    }
  })();

  themeInflight.set(url, work);
  try {
    const theme = await work;
    themeCache.set(url, theme);
    return theme;
  } finally {
    themeInflight.delete(url);
  }
}

const artworkThemeCache = new TtlLruCache<PosterTheme | null>({ maxEntries: THEME_CACHE_MAX });
const artworkThemeInflight = new Map<string, Promise<PosterTheme | null>>();

/**
 * Theme from still/poster art for Now Playing when no title logo exists.
 * Picks light vs dark surface from mean image luminance so text contrasts the art.
 */
export async function themeFromArtwork(url: string): Promise<PosterTheme | null> {
  if (artworkThemeCache.has(url)) return artworkThemeCache.get(url)!;
  const pending = artworkThemeInflight.get(url);
  if (pending) return pending;

  const work = (async (): Promise<PosterTheme | null> => {
    try {
      const imageData = await readImageData(url, 48);
      if (!imageData) return null;
      const sample = sampleImageColors(imageData.data);
      if (!sample.accent && !sample.meanInk) return null;
      const accent =
        sample.accent ||
        mix(sample.meanInk!, { r: 160, g: 150, b: 140 }, 0.25);
      // Bright art → dark ink on light field; dark art → light ink on dark field.
      if (sample.inkLuminance > 0.52) {
        return buildLightTheme(accent);
      }
      return buildDarkTheme(accent, { forLogo: true });
    } catch {
      return null;
    }
  })();

  artworkThemeInflight.set(url, work);
  try {
    const theme = await work;
    artworkThemeCache.set(url, theme);
    return theme;
  } finally {
    artworkThemeInflight.delete(url);
  }
}

/** Prefer logo theme; fall back to artwork so NP is never unthemed when art exists. */
export async function themeFromNowPlayingVisuals(opts: {
  logoUrl?: string | null;
  artUrl?: string | null;
}): Promise<PosterTheme | null> {
  const logo = (opts.logoUrl || '').trim();
  if (logo) {
    const fromLogo = await themeFromLogo(logo);
    if (fromLogo) return fromLogo;
  }
  const art = (opts.artUrl || '').trim();
  if (art) return themeFromArtwork(art);
  return null;
}

const logoThemeCache = new TtlLruCache<PosterTheme | null>({ maxEntries: THEME_CACHE_MAX });
const logoThemeInflight = new Map<string, Promise<PosterTheme | null>>();

/**
 * Theme from a title logo: dark ink → light parchment field; light/bright ink → dark field.
 * Accents come from logo color sampling (transparent pixels ignored).
 */
export async function themeFromLogo(url: string): Promise<PosterTheme | null> {
  if (logoThemeCache.has(url)) return logoThemeCache.get(url)!;
  const pending = logoThemeInflight.get(url);
  if (pending) return pending;

  const work = (async (): Promise<PosterTheme | null> => {
    try {
      const imageData = await readImageData(url, 48);
      if (!imageData) return null;
      return themeFromLogoSample(sampleImageColors(imageData.data));
    } catch {
      return null;
    }
  })();

  logoThemeInflight.set(url, work);
  try {
    const theme = await work;
    logoThemeCache.set(url, theme);
    return theme;
  } finally {
    logoThemeInflight.delete(url);
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Same-origin / app-base URLs must not use crossOrigin anonymous — that
    // taints canvas sampling when the response omits CORS headers.
    const isAppRelative =
      url.startsWith('/api/') ||
      url.startsWith('/picontrol/api/') ||
      (url.startsWith('/') && !url.startsWith('//'));
    let sameOriginAbsolute = false;
    try {
      if (typeof window !== 'undefined' && /^https?:\/\//i.test(url)) {
        sameOriginAbsolute = new URL(url).origin === window.location.origin;
      }
    } catch {
      sameOriginAbsolute = false;
    }
    const sameOrigin = isAppRelative || sameOriginAbsolute;
    if (!sameOrigin) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('poster_load_failed'));
    // Same-origin API images (HA entity picture, already-proxied CDN) — load directly.
    // External CDN hosts go through /api/image-proxy for CORS + allowlisting.
    if (isAppRelative) {
      img.src = url.startsWith('/') ? withAppBase(url.replace(/^\/picontrol/, '') || url) : url;
    } else if (sameOriginAbsolute) {
      img.src = url;
    } else {
      img.src = withAppBase(`/api/image-proxy?url=${encodeURIComponent(shrinkTmdb(url))}&w=160`);
    }
  });
}

function shrinkTmdb(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname.includes('image.tmdb.org')) {
      u.pathname = u.pathname.replace(/\/t\/p\/w\d+\//, '/t/p/w185/');
      return u.toString();
    }
  } catch {
    /* ignore */
  }
  return url;
}

/** Detail-stage tokens only — keep shell --accent/--bg out of the stage subtree. */
export function themeToStageCssVars(theme: PosterTheme): Record<string, string> {
  return {
    '--theme-bg': theme.bg,
    '--theme-accent': theme.accent,
    '--theme-accent-deep': theme.accentDeep,
    '--theme-header': theme.header,
    '--theme-subhead': theme.subhead,
    '--theme-text': theme.text,
    '--theme-btn-text': theme.btnText,
  };
}

/**
 * Shell poster chrome only (accent + surfaces). Menu/text tokens stay on the
 * section palette so nav ink does not flicker during remaps.
 */
export function themeToCssVars(theme: PosterTheme): Record<string, string> {
  return {
    '--theme-bg': theme.bg,
    '--theme-accent': theme.accent,
    '--theme-accent-deep': theme.accentDeep,
    '--accent': theme.accent,
    '--accent-lite': theme.accent,
    '--accent-deep': theme.accentDeep,
    '--bg-dark': theme.bg,
    '--bg-base-top': theme.bg,
    '--bg-base-mid': theme.bg,
    '--bg-base-bot': theme.accentDeep,
    '--on-accent': theme.btnText,
  };
}
