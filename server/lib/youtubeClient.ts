import { config } from '../config.js';
import { decodeMediaText } from './decodeMediaText.js';

export type YoutubeVideoDto = {
  id: string;
  title: string;
  channelTitle: string;
  description: string;
  /** Best available thumbnail URL (hqdefault — maxres often 404s). */
  thumbnailUrl: string | null;
};

type YtThumbSet = {
  default?: { url?: string };
  medium?: { url?: string };
  high?: { url?: string };
  standard?: { url?: string };
  maxres?: { url?: string };
};

type YtSnippet = {
  title?: string;
  channelTitle?: string;
  description?: string;
  thumbnails?: YtThumbSet;
};

/** hqdefault always exists; maxresdefault is listed by videos.list but often 404s. */
export function youtubeHqThumbUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
}

/** Prefer API `high` (hqdefault). Never use maxres — it breaks NP art after refresh. */
export function pickYoutubeThumb(videoId: string, thumbs?: YtThumbSet): string {
  const url =
    thumbs?.high?.url ||
    thumbs?.standard?.url ||
    thumbs?.medium?.url ||
    thumbs?.default?.url ||
    null;
  if (url && !/\/maxresdefault\b/i.test(url)) return url;
  return youtubeHqThumbUrl(videoId);
}

/** Detect YouTube / YouTube TV / YouTube Music from HA app labels. */
export function isYoutubeApp(appName?: string | null, contentType?: string | null): boolean {
  const app = (appName || '').trim().toLowerCase();
  const type = (contentType || '').trim().toLowerCase();
  if (!app && !type) return false;
  // Roku ECP channel id for YouTube (Rock U often surfaces this as app_id when name is missing).
  if (app === '837') return true;
  const blob = `${app} ${type}`;
  if (blob.includes('youtube')) return true;
  if (blob.includes('com.google.android.youtube')) return true;
  return false;
}

/** Extract an 11-char YouTube video id from a URL or bare id. */
export function parseYoutubeVideoId(raw?: string | null): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(s.startsWith('http') ? s : `https://${s}`);
    if (u.hostname.includes('youtu.be')) {
      const id = u.pathname.split('/').filter(Boolean)[0] || '';
      return /^[\w-]{11}$/.test(id) ? id : null;
    }
    const v = u.searchParams.get('v');
    if (v && /^[\w-]{11}$/.test(v)) return v;
    const parts = u.pathname.split('/').filter(Boolean);
    const embedIdx = parts.indexOf('embed');
    if (embedIdx >= 0 && parts[embedIdx + 1] && /^[\w-]{11}$/.test(parts[embedIdx + 1])) {
      return parts[embedIdx + 1];
    }
    const shortsIdx = parts.indexOf('shorts');
    if (shortsIdx >= 0 && parts[shortsIdx + 1] && /^[\w-]{11}$/.test(parts[shortsIdx + 1])) {
      return parts[shortsIdx + 1];
    }
  } catch {
    /* not a URL */
  }
  const m = s.match(/(?:v=|\/embed\/|\/shorts\/|youtu\.be\/)([\w-]{11})/);
  return m?.[1] || null;
}

function mapSnippet(id: string, sn?: YtSnippet): YoutubeVideoDto | null {
  if (!id || !sn?.title) return null;
  return {
    id,
    title: decodeMediaText(sn.title),
    channelTitle: decodeMediaText(sn.channelTitle || ''),
    description: decodeMediaText(sn.description || ''),
    thumbnailUrl: pickYoutubeThumb(id, sn.thumbnails),
  };
}

export async function getYoutubeVideo(id: string): Promise<YoutubeVideoDto | null> {
  const key = config.youtube.apiKey;
  if (!key || !id) return null;
  try {
    const u = new URL('https://www.googleapis.com/youtube/v3/videos');
    u.searchParams.set('part', 'snippet');
    u.searchParams.set('id', id);
    u.searchParams.set('key', key);
    const res = await fetch(u.toString(), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      items?: Array<{ id?: string; snippet?: YtSnippet }>;
    };
    const item = data.items?.[0];
    return item?.id ? mapSnippet(item.id, item.snippet) : null;
  } catch {
    return null;
  }
}

export async function searchYoutubeVideos(
  query: string,
  maxResults = 8
): Promise<YoutubeVideoDto[]> {
  const key = config.youtube.apiKey;
  const q = query.trim();
  if (!key || !q) return [];
  try {
    const u = new URL('https://www.googleapis.com/youtube/v3/search');
    u.searchParams.set('part', 'snippet');
    u.searchParams.set('type', 'video');
    u.searchParams.set('q', q);
    u.searchParams.set('maxResults', String(Math.min(Math.max(maxResults, 1), 15)));
    u.searchParams.set('key', key);
    const res = await fetch(u.toString(), { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      console.warn(
        `[youtube] search failed ${res.status}: ${body.slice(0, 200) || res.statusText}`
      );
      return [];
    }
    const data = (await res.json()) as {
      items?: Array<{ id?: { videoId?: string }; snippet?: YtSnippet }>;
    };
    const out: YoutubeVideoDto[] = [];
    for (const item of data.items || []) {
      const id = item.id?.videoId;
      if (!id) continue;
      const mapped = mapSnippet(id, item.snippet);
      if (mapped) out.push(mapped);
    }
    return out;
  } catch {
    return [];
  }
}
