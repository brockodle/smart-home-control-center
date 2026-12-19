import { useEffect, useState } from 'react';
import { withAppBase } from './appBase';
import { api } from './api';

export type HubWallpaperMeta = {
  url: string;
  isDefault: boolean;
  updatedAt?: number | null;
};

export const HUB_WALLPAPER_CHANGED = 'hub-wallpaper:changed';

const DEFAULT_URL = '/hub-window-default.jpg';
const POLL_MS = 8_000;
const HUB_DISPLAY_MAX_W = 1920;

/** Target width for optimized hub wallpaper (device pixels, capped). */
export function hubWallpaperDisplayWidth(): number {
  if (typeof window === 'undefined') return 1280;
  const cssW = Math.max(window.innerWidth || 0, window.screen?.width || 0, 640);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  return Math.min(HUB_DISPLAY_MAX_W, Math.max(640, Math.ceil(cssW * dpr)));
}

function withWallpaperWidth(url: string, width: number): string {
  if (!url.includes('/api/hub-wallpaper/image')) return url;
  try {
    const u = new URL(url, 'http://local.invalid');
    u.searchParams.set('w', String(width));
    return `${u.pathname}?${u.searchParams.toString()}`;
  } catch {
    const join = url.includes('?') ? '&' : '?';
    return `${url}${join}w=${width}`;
  }
}

function absoluteWallpaperUrl(url: string): string {
  if (!url) return withAppBase(DEFAULT_URL);
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('blob:')) {
    return url;
  }
  return withAppBase(url.startsWith('/') ? url : `/${url}`);
}

export function hubWallpaperCssValue(url: string): string {
  return `url("${absoluteWallpaperUrl(url)}")`;
}

export async function fetchHubWallpaperMeta(): Promise<HubWallpaperMeta> {
  try {
    return await api<HubWallpaperMeta>('/api/hub-wallpaper');
  } catch {
    return { url: DEFAULT_URL, isDefault: true, updatedAt: null };
  }
}

export async function uploadHubWallpaper(file: File): Promise<HubWallpaperMeta> {
  const buf = await file.arrayBuffer();
  const res = await fetch(withAppBase('/api/hub-wallpaper'), {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
    },
    body: buf,
  });
  const data = (await res.json().catch(() => ({}))) as HubWallpaperMeta & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Upload failed (${res.status})`);
  }
  dispatchHubWallpaperChanged(data);
  return data;
}

export async function resetHubWallpaper(): Promise<HubWallpaperMeta> {
  const data = await api<HubWallpaperMeta>('/api/hub-wallpaper', { method: 'DELETE' });
  dispatchHubWallpaperChanged(data);
  return data;
}

function dispatchHubWallpaperChanged(meta: HubWallpaperMeta) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(HUB_WALLPAPER_CHANGED, { detail: meta }));
}

let blobObjectUrl: string | null = null;

function revokeBlobUrl() {
  if (blobObjectUrl) {
    URL.revokeObjectURL(blobObjectUrl);
    blobObjectUrl = null;
  }
}

/**
 * Resolve a CSS url() that works cross-device: default public asset as-is;
 * custom account images are fetched with credentials into a blob URL so CSS
 * background-image always has the bytes (cookie edge cases / stale caches).
 */
async function resolveCssImageUrl(meta: HubWallpaperMeta): Promise<string> {
  if (meta.isDefault || !meta.url.includes('/api/hub-wallpaper/image')) {
    revokeBlobUrl();
    return absoluteWallpaperUrl(meta.url || DEFAULT_URL);
  }
  try {
    const sized = withWallpaperWidth(meta.url, hubWallpaperDisplayWidth());
    const res = await fetch(absoluteWallpaperUrl(sized), { credentials: 'include' });
    if (!res.ok) return absoluteWallpaperUrl(DEFAULT_URL);
    const blob = await res.blob();
    revokeBlobUrl();
    blobObjectUrl = URL.createObjectURL(blob);
    return blobObjectUrl;
  } catch {
    return absoluteWallpaperUrl(DEFAULT_URL);
  }
}

/** Sample average luminance → light (outdoor day) vs dark (night/dim) for UI contrast. */
export function sampleHubImageTone(url: string): Promise<'light' | 'dark'> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve('light');
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        const size = 48;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve('light');
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
        }
        resolve(sum / (data.length / 4) > 118 ? 'light' : 'dark');
      } catch {
        resolve('light');
      }
    };
    img.onerror = () => resolve('light');
    img.src = url.startsWith('blob:') ? url : absoluteWallpaperUrl(url);
  });
}

/** Apply --hub-window-image + data-hub-tone on .app (hub CSS reads both). */
export async function applyHubWindowImageVar(meta: HubWallpaperMeta | string): Promise<void> {
  if (typeof document === 'undefined') return;
  const app = document.querySelector('.app') as HTMLElement | null;
  if (!app) return;
  const normalized: HubWallpaperMeta =
    typeof meta === 'string'
      ? {
          url: meta,
          isDefault: !meta.includes('/api/hub-wallpaper/image'),
          updatedAt: null,
        }
      : meta;
  const cssUrl = await resolveCssImageUrl(normalized);
  app.style.setProperty('--hub-window-image', `url("${cssUrl}")`);
  void sampleHubImageTone(cssUrl).then((tone) => {
    const el = document.querySelector('.app') as HTMLElement | null;
    if (!el) return;
    el.dataset.hubTone = tone;
  });
}

function metaKey(m: HubWallpaperMeta): string {
  return `${m.isDefault ? '1' : '0'}|${m.updatedAt ?? ''}|${m.url}`;
}

/** Load + keep --hub-window-image in sync for the signed-in account (all devices). */
export function useHubWindowWallpaper(): HubWallpaperMeta {
  const [meta, setMeta] = useState<HubWallpaperMeta>({
    url: DEFAULT_URL,
    isDefault: true,
    updatedAt: null,
  });

  useEffect(() => {
    let cancelled = false;
    let lastKey = '';

    const apply = async (m: HubWallpaperMeta) => {
      const key = metaKey(m);
      if (key === lastKey) return;
      lastKey = key;
      if (!cancelled) setMeta(m);
      await applyHubWindowImageVar(m);
    };

    const refresh = async () => {
      const m = await fetchHubWallpaperMeta();
      if (cancelled) return;
      await apply(m);
    };

    void refresh();

    const onChange = (ev: Event) => {
      const detail = (ev as CustomEvent<HubWallpaperMeta>).detail;
      if (!detail?.url) return;
      void apply(detail);
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') void refresh();
    };

    window.addEventListener(HUB_WALLPAPER_CHANGED, onChange);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    const poll = window.setInterval(() => void refresh(), POLL_MS);

    return () => {
      cancelled = true;
      window.removeEventListener(HUB_WALLPAPER_CHANGED, onChange);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
      window.clearInterval(poll);
    };
  }, []);

  return meta;
}
