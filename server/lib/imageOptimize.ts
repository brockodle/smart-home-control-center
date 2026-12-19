import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.js';

const CACHE_DIR = path.join(DATA_DIR, 'image-cache');
const IMAGE_CACHE_MAX_FILES = 500;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SharpFn = (input: Buffer, opts?: { failOn?: string }) => any;

let sharpPromise: Promise<SharpFn | null> | null = null;

/** Lazy-load sharp so a bad Node/sharp pair cannot crash API boot. */
async function loadSharp(): Promise<SharpFn | null> {
  if (!sharpPromise) {
    sharpPromise = import('sharp')
      .then((m) => (m as { default?: SharpFn }).default ?? (m as unknown as SharpFn))
      .catch((err) => {
        console.warn(
          '[imageOptimize] sharp unavailable — serving original images:',
          err instanceof Error ? err.message : err
        );
        return null;
      });
  }
  return sharpPromise;
}

export type OptimizeOpts = {
  width?: number;
  quality?: number;
  /** Upper clamp for width (default 800). Hub wallpaper uses up to 1920. */
  maxWidth?: number;
};

function ensureCacheDir(): void {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

/** Best-effort: keep image-cache under a hard file count for long-lived installs. */
function pruneImageCache(): void {
  try {
    const names = fs.readdirSync(CACHE_DIR);
    if (names.length <= IMAGE_CACHE_MAX_FILES) return;
    const ranked = names
      .map((name) => {
        const full = path.join(CACHE_DIR, name);
        try {
          const st = fs.statSync(full);
          return { full, mtime: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { full: string; mtime: number } => Boolean(x))
      .sort((a, b) => a.mtime - b.mtime);
    const excess = ranked.length - IMAGE_CACHE_MAX_FILES;
    for (let i = 0; i < excess; i++) {
      try {
        fs.unlinkSync(ranked[i]!.full);
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

export function clampImageWidth(raw: unknown, fallback = 240, maxWidth = 800): number {
  const max = Math.min(1920, Math.max(80, Math.round(maxWidth) || 800));
  const n = Number(raw);
  if (!Number.isFinite(n)) return Math.min(max, Math.max(80, fallback));
  return Math.min(max, Math.max(80, Math.round(n)));
}

export function clampImageQuality(raw: unknown, fallback = 70): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(90, Math.max(40, Math.round(n)));
}

function cacheKey(sourceKey: string, width: number, quality: number): string {
  const hash = crypto.createHash('sha1').update(sourceKey).digest('hex').slice(0, 24);
  return `${hash}_w${width}_q${quality}.webp`;
}

/**
 * Resize + encode WebP with a disk cache under DATA_DIR/image-cache.
 * Falls back to the original buffer on sharp failure (with a real image MIME).
 */
export async function optimizeImageBuffer(
  input: Buffer,
  sourceKey: string,
  opts: OptimizeOpts = {}
): Promise<{ buffer: Buffer; contentType: string; fromCache: boolean }> {
  const maxWidth = opts.maxWidth ?? 800;
  const width = clampImageWidth(opts.width, 240, maxWidth);
  const quality = clampImageQuality(opts.quality, 70);
  ensureCacheDir();
  const file = path.join(CACHE_DIR, cacheKey(sourceKey, width, quality));

  try {
    if (fs.existsSync(file)) {
      return { buffer: fs.readFileSync(file), contentType: 'image/webp', fromCache: true };
    }
  } catch {
    /* ignore cache read errors */
  }

  const sharp = await loadSharp();
  if (!sharp) {
    return {
      buffer: input,
      contentType: sniffImageContentType(input),
      fromCache: false,
    };
  }

  try {
    const buffer = await sharp(input, { failOn: 'none' })
      .rotate()
      .resize({
        width,
        height: width,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality })
      .toBuffer();
    if (!buffer.length) throw new Error('empty webp');
    try {
      fs.writeFileSync(file, buffer);
      pruneImageCache();
    } catch {
      /* ignore cache write errors */
    }
    return { buffer, contentType: 'image/webp', fromCache: false };
  } catch {
    return {
      buffer: input,
      contentType: sniffImageContentType(input),
      fromCache: false,
    };
  }
}

/** Best-effort magic-byte sniff so <img> never gets application/octet-stream. */
export function sniffImageContentType(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) {
    return 'image/gif';
  }
  return 'image/jpeg';
}
