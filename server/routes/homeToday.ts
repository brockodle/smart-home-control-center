import { Router } from 'express';
import { config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import { jellyfinHeaders } from '../lib/jellyfinItems.js';
import {
  absItemCoverApiPath,
  audiobookshelfConfigured,
  getAbsMediaProgress,
  itemAuthor,
  itemTitle,
  listAbsInProgress,
} from '../lib/audiobookshelfClient.js';
import { getUpNextListPayload, type UpNextEnrichedListItem } from './upNext.js';

export const homeTodayRouter = Router();

export type HomeTodayItem = {
  id: string;
  source: 'upnext' | 'jellyfin' | 'audiobookshelf';
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  href: string;
};

/** Today + Continue are independent lists (not mutually exclusive). */
export type HomeTodayPayload = {
  today: HomeTodayItem[];
  continue: HomeTodayItem[];
};

const CAP = 3;

function upNextHref(item: { id: string; type: 'movie' | 'tv' }): string {
  const base = item.type === 'movie' ? '/media/up-next/movies/' : '/media/up-next/tv/';
  return `${base}?select=${encodeURIComponent(item.id)}`;
}

function focusSubtitle(item: UpNextEnrichedListItem): string | null {
  if (item.focus?.label) return item.focus.label;
  if (item.type === 'tv' && item.nextDate) {
    const sn = item.focus?.seasonNumber;
    const en = item.focus?.episodeNumber;
    if (sn && en) return `S${sn}E${en} · new episode`;
    return 'New episode';
  }
  if (item.type === 'movie' && item.nextDate) return 'Available today';
  return null;
}

function airsTodayItems(payload: Awaited<ReturnType<typeof getUpNextListPayload>>): HomeTodayItem[] {
  const pool = [...payload.active, ...payload.comingSoon];
  const hits = pool.filter((item) => item.airsToday && item.type === 'tv');
  hits.sort((a, b) => {
    const aActive = payload.active.some((x) => x.id === a.id) ? 0 : 1;
    const bActive = payload.active.some((x) => x.id === b.id) ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    return (a.priority || 0) - (b.priority || 0);
  });
  return hits.slice(0, CAP).map((item) => ({
    id: item.id,
    source: 'upnext' as const,
    title: item.title,
    subtitle: focusSubtitle(item),
    posterUrl: item.posterUrl || null,
    href: upNextHref(item),
  }));
}

function isContinueFocus(item: UpNextEnrichedListItem): boolean {
  const src = item.focus?.source;
  if (src === 'now_playing' || src === 'last_play' || src === 'jellyfin') return true;
  if (item.progress?.seasonNumber && item.progress?.episodeNumber) return true;
  if (typeof item.focus?.progressPercent === 'number' && item.focus.progressPercent > 0) return true;
  return false;
}

async function jellyfinContinueItems(): Promise<HomeTodayItem[]> {
  if (!config.jellyfin.url || !config.jellyfin.userId) return [];
  try {
    const r = await upstreamJson(
      `${config.jellyfin.url}/Users/${encodeURIComponent(config.jellyfin.userId)}/Items/Resume?Limit=6`,
      { headers: jellyfinHeaders() }
    );
    if (!r.ok || !r.data) return [];
    const raw = r.data as { Items?: Array<Record<string, unknown>> };
    const items = Array.isArray(raw.Items)
      ? raw.Items
      : Array.isArray(r.data)
        ? (r.data as Array<Record<string, unknown>>)
        : [];
    const out: HomeTodayItem[] = [];
    for (const it of items) {
      const id = typeof it.Id === 'string' ? it.Id : '';
      if (!id) continue;
      const type = typeof it.Type === 'string' ? it.Type : '';
      const series = typeof it.SeriesName === 'string' ? it.SeriesName : '';
      const name = typeof it.Name === 'string' ? it.Name : 'Untitled';
      const title = series || name;
      const season = typeof it.ParentIndexNumber === 'number' ? it.ParentIndexNumber : null;
      const episode = typeof it.IndexNumber === 'number' ? it.IndexNumber : null;
      let subtitle: string | null = null;
      if (type === 'Episode' && season && episode) subtitle = `S${season}E${episode}`;
      else if (series && name !== series) subtitle = name;
      const userData = it.UserData as { PlayedPercentage?: number } | undefined;
      if (typeof userData?.PlayedPercentage === 'number' && userData.PlayedPercentage > 0) {
        const pct = Math.round(userData.PlayedPercentage);
        subtitle = subtitle ? `${subtitle} · ${pct}%` : `${pct}%`;
      }
      out.push({
        id: `jf:${id}`,
        source: 'jellyfin',
        title,
        subtitle,
        posterUrl: `/api/jellyfin/items/${encodeURIComponent(id)}/image?maxWidth=120`,
        href: '/media/jellyfin/',
      });
      if (out.length >= CAP) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function absContinueItems(): Promise<HomeTodayItem[]> {
  if (!audiobookshelfConfigured()) return [];
  try {
    const r = await listAbsInProgress(6);
    if (!r.ok) return [];
    const out: HomeTodayItem[] = [];
    for (const item of r.items) {
      if (out.length >= CAP) break;
      const prog = await getAbsMediaProgress(item.id);
      const p = prog.progress;
      if (p?.isFinished) continue;
      const progress =
        typeof p?.progress === 'number'
          ? p.progress
          : typeof p?.currentTime === 'number' && typeof p?.duration === 'number' && p.duration > 0
            ? p.currentTime / p.duration
            : null;
      const author = itemAuthor(item);
      const pct = progress != null ? Math.round(progress * 100) : null;
      const subtitle =
        [author || null, pct != null ? `${pct}%` : null].filter(Boolean).join(' · ') || null;
      out.push({
        id: `abs:${item.id}`,
        source: 'audiobookshelf',
        title: itemTitle(item),
        subtitle,
        posterUrl: absItemCoverApiPath(item.id, 120) || null,
        href: '/media/audiobooks/',
      });
    }
    return out;
  } catch {
    return [];
  }
}

homeTodayRouter.get('/today', async (_req, res) => {
  try {
    const upNext = await getUpNextListPayload({ waitForFocus: true });
    const today = airsTodayItems(upNext);
    const todayIds = new Set(today.map((i) => i.id));

    const continueUpNext: HomeTodayItem[] = upNext.active
      .filter((item) => !todayIds.has(item.id) && isContinueFocus(item))
      .slice(0, CAP)
      .map((item) => ({
        id: item.id,
        source: 'upnext' as const,
        title: item.title,
        subtitle: item.focus?.label || (item.type === 'tv' ? 'Continue watching' : 'Continue'),
        posterUrl: item.posterUrl || null,
        href: upNextHref(item),
      }));

    const [jf, abs] = await Promise.all([jellyfinContinueItems(), absContinueItems()]);

    const cont: HomeTodayItem[] = [];
    const seen = new Set<string>();
    const push = (row: HomeTodayItem) => {
      if (seen.has(row.id) || cont.length >= CAP) return;
      seen.add(row.id);
      cont.push(row);
    };
    for (const row of continueUpNext) push(row);
    for (const row of jf) push(row);
    for (const row of abs) push(row);

    const payload: HomeTodayPayload = { today, continue: cont };
    res.json(payload);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});
