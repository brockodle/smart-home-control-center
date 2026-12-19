import sharp from 'sharp';
import { isAllowedImageHost } from './imageHostAllowlist.js';

export type SampledTheme = {
  accent: string;
  accentDeep: string;
  accentRgb: [number, number, number];
  accentDeepRgb: [number, number, number];
};

type Rgb = { r: number; g: number; b: number };

function clamp(n: number, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function rgbToHex({ r, g, b }: Rgb): string {
  return `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('')}`;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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

function sampleRawColors(data: Buffer, channels: number): Rgb | null {
  const buckets = new Map<string, { count: number; score: number }>();
  let accent: Rgb | null = null;
  let bestScore = 0;
  let opaqueCount = 0;

  for (let i = 0; i < data.length; i += channels) {
    const a = channels === 4 ? data[i + 3] : 255;
    if (a < 200) continue;
    const rgb = { r: data[i], g: data[i + 1], b: data[i + 2] };
    opaqueCount += 1;
    const s = scorePixel(rgb);
    if (s <= 0) continue;
    const key = quantize(rgb);
    const prev = buckets.get(key);
    if (prev) {
      prev.count += 1;
      prev.score += s;
    } else {
      buckets.set(key, { count: 1, score: s });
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
  if (!opaqueCount || !accent) return null;
  return accent;
}

function buildTheme(accent: Rgb): SampledTheme {
  const accentDeep = mix(accent, { r: 0, g: 0, b: 0 }, 0.35);
  const accentHex = rgbToHex(accent);
  const accentDeepHex = rgbToHex(accentDeep);
  return {
    accent: accentHex,
    accentDeep: accentDeepHex,
    accentRgb: hexToRgb(accentHex) || [accent.r, accent.g, accent.b],
    accentDeepRgb: hexToRgb(accentDeepHex) || [accentDeep.r, accentDeep.g, accentDeep.b],
  };
}

const cache = new Map<string, { at: number; theme: SampledTheme | null }>();
const CACHE_MS = 30 * 60 * 1000;

function normalizeImageUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (url.startsWith('/api/image-proxy?url=')) {
    try {
      const u = new URL(url, 'http://local');
      const inner = u.searchParams.get('url');
      return inner || null;
    } catch {
      return null;
    }
  }
  return url;
}

export async function sampleThemeFromImageUrl(rawUrl: string): Promise<SampledTheme | null> {
  const url = normalizeImageUrl(rawUrl);
  if (!url) return null;

  const cached = cache.get(url);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.theme;

  let theme: SampledTheme | null = null;
  try {
    const parsed = new URL(url);
    if (!isAllowedImageHost(parsed.hostname)) {
      cache.set(url, { at: Date.now(), theme: null });
      return null;
    }
    const res = await fetch(url, {
      headers: { Accept: 'image/*,*/*' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      cache.set(url, { at: Date.now(), theme: null });
      return null;
    }
    const input = Buffer.from(await res.arrayBuffer());
    const { data, info } = await sharp(input)
      .resize(48, 48, { fit: 'inside' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const accent = sampleRawColors(data, info.channels);
    theme = accent ? buildTheme(accent) : null;
  } catch {
    theme = null;
  }

  cache.set(url, { at: Date.now(), theme });
  return theme;
}

export function hexToRgbTuple(hex: string): [number, number, number] | null {
  return hexToRgb(hex);
}
