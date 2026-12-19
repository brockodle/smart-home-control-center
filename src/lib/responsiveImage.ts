/**
 * Responsive <img> helpers: width-variant srcset for API image URLs and hub icons.
 */

import { withAppBase } from './appBase';

const MIN_W = 80;
const MAX_W = 800;

export function clampResponsiveWidth(width: number): number {
  if (!Number.isFinite(width)) return 160;
  return Math.min(MAX_W, Math.max(MIN_W, Math.round(width)));
}

/** True when this URL can vary download size via a query param. */
export function canVaryImageWidth(url: string): boolean {
  if (!url) return false;
  const path = url.startsWith('http')
    ? (() => {
        try {
          return new URL(url).pathname;
        } catch {
          return url;
        }
      })()
    : url;
  return (
    path.includes('/api/image-proxy') ||
    path.includes('/api/ha/entity-picture/') ||
    (path.includes('/api/ha/camera/') && path.includes('/snapshot')) ||
    (path.includes('/api/immich/assets/') && path.includes('/thumbnail')) ||
    /\/api\/audiobookshelf\/items\/[^/]+\/cover/.test(path) ||
    /\/api\/jellyfin\/items\/[^/]+\/image/.test(path)
  );
}

/**
 * Return a same-URL with the width query set (`w`, `width`, `maxWidth`, or `maxHeight`).
 * Leaves non-sizable URLs unchanged.
 */
export function withImageWidth(url: string, width: number): string {
  if (!url || !canVaryImageWidth(url)) return url;
  const w = clampResponsiveWidth(width);
  const abs = url.startsWith('http');
  let u: URL;
  try {
    u = abs ? new URL(url) : new URL(url, 'http://responsive.local');
  } catch {
    return url;
  }

  if (u.searchParams.has('width')) {
    u.searchParams.set('width', String(w));
  } else if (u.searchParams.has('maxWidth')) {
    u.searchParams.set('maxWidth', String(w));
  } else if (u.pathname.includes('/api/jellyfin/') && u.pathname.includes('/image')) {
    // Width descriptors must drive maxWidth — maxHeight undersizes 2∶3 posters.
    u.searchParams.delete('maxHeight');
    u.searchParams.set('maxWidth', String(w));
  } else if (u.searchParams.has('maxHeight')) {
    u.searchParams.set('maxHeight', String(w));
  } else {
    u.searchParams.set('w', String(w));
  }

  if (abs) return u.toString();
  return `${u.pathname}${u.search}${u.hash}`;
}

export function buildSrcSet(url: string, widths: readonly number[]): string | undefined {
  if (!canVaryImageWidth(url) || widths.length < 2) return undefined;
  const unique = [...new Set(widths.map(clampResponsiveWidth))].sort((a, b) => a - b);
  if (unique.length < 2) return undefined;
  return unique.map((w) => `${withImageWidth(url, w)} ${w}w`).join(', ');
}

export type ResponsiveImageProps = {
  src: string;
  srcSet?: string;
  sizes?: string;
  width?: number;
  height?: number;
};

/** API / proxy image → src + srcSet + sizes. */
export function buildResponsiveImageProps(
  url: string,
  opts: {
    widths?: readonly number[];
    sizes: string;
    /** Preferred src width (defaults to middle candidate). */
    srcWidth?: number;
    width?: number;
    height?: number;
  }
): ResponsiveImageProps {
  const widths = opts.widths?.length ? opts.widths : ([160, 320, 480] as const);
  const sorted = [...new Set([...widths].map(clampResponsiveWidth))].sort((a, b) => a - b);
  const srcWidth =
    opts.srcWidth != null
      ? clampResponsiveWidth(opts.srcWidth)
      : sorted[Math.min(1, sorted.length - 1)]!;
  const src = withImageWidth(url, srcWidth);
  return {
    src,
    srcSet: buildSrcSet(url, sorted),
    sizes: opts.sizes,
    width: opts.width,
    height: opts.height,
  };
}

/** Hub tile icons: static multi-file set under /hub-icons/*.w{N}.webp */
export function hubIconResponsive(basename: string): ResponsiveImageProps {
  const file = (w: number) => withAppBase(`/hub-icons/${basename}.w${w}.webp`);
  return {
    src: file(160),
    srcSet: `${file(80)} 80w, ${file(160)} 160w, ${file(240)} 240w`,
    // CSS --hub-icon-w is 62–88px depending on tile/viewport.
    sizes: '88px',
    width: 80,
    height: 80,
  };
}

/** Common layout presets (display CSS sizes → download candidates). */
export const RESPONSIVE_PRESETS = {
  hubIcon: { widths: [80, 160, 240] as const, sizes: '88px' },
  /** Smart Home / media cards */
  cardArt: { widths: [80, 160, 240] as const, sizes: '56px' },
  miniArt: { widths: [80, 160, 240] as const, sizes: '48px' },
  sheetArt: { widths: [120, 240, 360] as const, sizes: '(max-width: 700px) 120px, 88px' },
  pageArt: {
    widths: [400, 640, 800] as const,
    sizes: '(max-width: 900px) 52vw, 280px',
  },
  hubNpArt: { widths: [80, 160] as const, sizes: '32px' },
  posterThumb: { widths: [120, 240, 360] as const, sizes: '(max-width: 700px) 28vw, 140px' },
  posterDetail: { widths: [200, 360, 520] as const, sizes: '(max-width: 900px) 40vw, 220px' },
  logo: { widths: [80, 160, 240] as const, sizes: '(max-width: 700px) 40vw, 160px' },
  providerIcon: { widths: [80, 160] as const, sizes: '28px' },
  absCoverSm: { widths: [80, 160, 240] as const, sizes: '80px' },
  absCoverMd: { widths: [120, 240, 360] as const, sizes: '120px' },
  absCoverLg: { widths: [160, 320, 480] as const, sizes: '160px' },
  searchPoster: { widths: [80, 160, 240] as const, sizes: '56px' },
  photoThumb: { widths: [160, 320, 480] as const, sizes: '(max-width: 700px) 30vw, 160px' },
  photoFull: { widths: [480, 720, 800] as const, sizes: '100vw' },
  cameraSnap: { widths: [240, 480, 720] as const, sizes: '(max-width: 700px) 90vw, 420px' },
} as const;
