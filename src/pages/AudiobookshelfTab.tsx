import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import ResponsiveImg from '../components/ResponsiveImg';
import ScrollJumpPane from '../components/ScrollJumpPane';
import { withAppBase } from '../lib/appBase';
import { api } from '../lib/api';
import { decodeMediaText } from '../lib/decodeMediaText';
import {
  isInteractionPaused,
  useInteractionPause,
  useLatePosterShellTheme,
  useMountAfterInteraction,
  usePageEnterGate,
} from '../lib/interactionPriority';
import { optimizedMediaUrl } from '../lib/mediaUrl';
import {
  categorizeMediaPlayer,
  mediaPlayerCategoryTier,
  mediaPlayerVisibleInControls,
} from '../lib/mediaPlayerSpeakers';
import { themeFromArtwork, themeFromPoster, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import { useSelectionContentGate } from '../lib/useSelectionContentGate';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import {
  mediaDeviceLabel,
  type HaMediaEntity,
} from '../lib/nowPlaying';
import type { ServicesConfig } from '../lib/types';

/** Server caps at 200; we page internally until the library is fully loaded. */
const FETCH_PAGE_SIZE = 100;

type AbsLibrary = { id: string; name: string; mediaType: string };

type AbsItem = {
  id: string;
  title: string;
  author: string;
  mediaType?: string;
  year?: string | null;
  duration?: number | null;
  currentTime?: number | null;
  progress?: number | null;
  isFinished?: boolean;
  asin?: string | null;
  seriesName?: string | null;
  seriesSequence?: number | null;
  description?: string | null;
  genres?: string[];
};

type AvailableBook = {
  asin: string;
  title: string;
  author: string;
  liberated: boolean;
  seriesName: string | null;
  seriesSequence: number | null;
  description: string | null;
  genres: string[];
  lengthInMinutes: number | null;
  narrator: string | null;
  coverUrl: string | null;
};

type AbsSeriesGroup = {
  key: string;
  name: string;
  books: AbsItem[];
  coverItemId: string;
  description: string | null;
  genres: string[];
  totalDuration: number;
  tileColor: string;
};

type SyncStatus = {
  running?: boolean;
  kind?: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  progress?: {
    done?: number;
    total?: number;
    pct?: number | null;
    current?: string;
    label?: string;
    succeededAsins?: string[];
    failedAsins?: string[];
  };
  code?: number | null;
  ok?: boolean;
  failed?: boolean;
  decryptFailed?: boolean;
  decryptFailedAsins?: string[];
};

function syncJobFailed(status: SyncStatus | null): boolean {
  if (!status) return false;
  if (status.failed === true) return true;
  if (status.ok === true) return false;
  if (typeof status.code === 'number') return status.code !== 0;
  return Boolean(status.decryptFailed);
}

function syncSucceededAsins(status: SyncStatus | null, fallback: string[]): string[] {
  const fromJob = status?.progress?.succeededAsins;
  if (Array.isArray(fromJob) && fromJob.length) return fromJob.map(String);
  if (syncJobFailed(status)) return [];
  return fallback;
}

function syncFailedAsins(status: SyncStatus | null, fallback: string[]): string[] {
  const fromJob = status?.progress?.failedAsins;
  if (Array.isArray(fromJob) && fromJob.length) return fromJob.map(String);
  const decrypt = status?.decryptFailedAsins;
  if (Array.isArray(decrypt) && decrypt.length) return decrypt.map(String);
  if (syncJobFailed(status)) return fallback;
  return [];
}

/** Jobs that change Available / ABS shelf (local UI or helper page :13379). */
function isShelfMutatingJob(status: SyncStatus | null): boolean {
  return /liberate|abs-scan|^scan$/i.test(String(status?.kind || ''));
}

function stripHtml(raw: string | null | undefined): string {
  if (!raw) return '';
  const decoded = decodeMediaText(raw);
  return decoded
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatProgressLabel(item: AbsItem): string | null {
  if (typeof item.progress === 'number' && item.progress > 0 && item.progress < 1) {
    return `${Math.round(item.progress * 100)}%`;
  }
  if (
    typeof item.currentTime === 'number' &&
    typeof item.duration === 'number' &&
    item.duration > 0 &&
    item.currentTime > 0
  ) {
    return `${Math.round((item.currentTime / item.duration) * 100)}%`;
  }
  return null;
}

function formatListenTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Exact H:MM:SS for Audible seek / copy. */
function formatExactTimestamp(seconds: number): string {
  const t = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function copyTimestamp(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

type ContinueFromAudibleItem = {
  asin: string;
  title: string;
  author: string;
  coverUrl: string | null;
  currentTimeSec: number;
  durationSec: number | null;
  timestamp: string;
  updatedAt: string;
};

function coverUrlForItem(id: string, width = 160): string {
  return withAppBase(`/api/audiobookshelf/items/${encodeURIComponent(id)}/cover?width=${width}`);
}

/** Shared collage layout class for series glance tiles + drawer hero. */
function seriesCollageClass(bookCount: number): string {
  const n = Math.max(1, bookCount);
  if (n === 1) return 'abs-series-collage abs-series-collage--one';
  if (n === 2) return 'abs-series-collage abs-series-collage--two';
  if (n === 3) return 'abs-series-collage abs-series-collage--three';
  return 'abs-series-collage abs-series-collage--many';
}

function SeriesCoverCollage({
  bookIds,
  max = 8,
  width = 160,
}: {
  bookIds: string[];
  max?: number;
  width?: number;
}) {
  const ids = bookIds.slice(0, max);
  if (!ids.length) return null;
  return (
    <div className={seriesCollageClass(ids.length)} aria-hidden>
      {ids.map((id) => (
        <ResponsiveImg
          key={id}
          className="abs-series-collage__cover"
          src={coverUrlForItem(id, width)}
          preset="absCoverSm"
          sizes={`${width}px`}
          widths={[80, 160, 240]}
          alt=""
          width={width}
          height={width}
        />
      ))}
    </div>
  );
}

/** Stable solid fill for series glance tiles (no network). */
function seriesTileColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  return `hsl(${hue} 36% 32%)`;
}

/** Map liberate job → %; soft-animates while Libation has not advanced `done`. */
function liberateProgressPercent(status: SyncStatus | null, now = Date.now()): number {
  if (!status) return 0;
  if (!status.running) {
    // Failed jobs must not soft-complete to 100% — that looked like success with no shelf update.
    if (syncJobFailed(status)) return 0;
    return 100;
  }
  const label = String(status.progress?.label || '').toLowerCase();
  const done = status.progress?.done;
  const total = status.progress?.total;
  if (typeof status.progress?.pct === 'number' && status.progress.pct > 0) {
    return Math.min(99, Math.max(8, status.progress.pct));
  }
  if (typeof done === 'number' && typeof total === 'number' && total > 0 && done > 0) {
    const ratio = Math.min(1, Math.max(0, done / total));
    if (/scan/.test(label)) return Math.round(82 + ratio * 12);
    if (ratio >= 1) return /scan/.test(label) ? 90 : 88;
    return Math.round(12 + ratio * 70);
  }
  if (/scan/.test(label)) return 88;
  if (/done/.test(label) && !/error/.test(label)) return 96;
  // Soft climb while a single liberate runs (done stays 0 until finished).
  const started = typeof status.startedAt === 'number' ? status.startedAt : now;
  const elapsedSec = Math.max(0, (now - started) / 1000);
  return Math.min(78, 8 + Math.floor(elapsedSec * 1.6));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function DownloadRing({ percent }: { percent: number }) {
  const p = Math.min(100, Math.max(0, percent));
  const r = 28;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - p / 100);
  return (
    <div className="abs-dl-ring" aria-hidden>
      <svg viewBox="0 0 72 72" width="72" height="72">
        <circle className="abs-dl-ring__track" cx="36" cy="36" r={r} />
        <circle
          className="abs-dl-ring__fill"
          cx="36"
          cy="36"
          r={r}
          style={{ strokeDasharray: c, strokeDashoffset: offset }}
        />
      </svg>
      <span className="abs-dl-ring__pct">{Math.round(p)}%</span>
    </div>
  );
}

function DeleteIconBtn({
  onClick,
  disabled,
  label = 'Delete audiobook',
}: {
  onClick: () => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      className="abs-del-btn"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!disabled) onClick();
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          e.preventDefault();
          onClick();
        }
      }}
    >
      <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
        <path
          fill="currentColor"
          d="M9 3h6a1 1 0 0 1 1 1v1h3a1 1 0 1 1 0 2h-1v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7H5a1 1 0 0 1 0-2h3V4a1 1 0 0 1 1-1Zm1 2v1h4V5h-4Zm-1 4a1 1 0 0 1 1 1v8a1 1 0 1 1-2 0v-8a1 1 0 0 1 1-1Zm4 0a1 1 0 0 1 1 1v8a1 1 0 1 1-2 0v-8a1 1 0 0 1 1-1Zm4 0a1 1 0 0 1 1 1v8a1 1 0 1 1-2 0v-8a1 1 0 0 1 1-1Z"
        />
      </svg>
    </div>
  );
}

/** Nested inside chip/tile `<button>`s — must not be a real `<button>`. */
function CopyTimestampControl({
  label,
  title,
  onCopy,
}: {
  label: string;
  title: string;
  onCopy: () => void;
}) {
  return (
    <span
      role="button"
      tabIndex={0}
      className="abs-exact-time__copy"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onCopy();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
          e.preventDefault();
          onCopy();
        }
      }}
    >
      {label}
    </span>
  );
}

function groupAbsBySeries(items: AbsItem[]): { series: AbsSeriesGroup[]; standalone: AbsItem[] } {
  const bySeries = new Map<string, AbsItem[]>();
  const standalone: AbsItem[] = [];

  for (const item of items) {
    const name = (item.seriesName || '').trim();
    if (!name) {
      standalone.push(item);
      continue;
    }
    const list = bySeries.get(name) || [];
    list.push(item);
    bySeries.set(name, list);
  }

  const series: AbsSeriesGroup[] = [];
  for (const [name, books] of bySeries) {
    const sorted = [...books].sort((a, b) => {
      const sa = a.seriesSequence ?? Number.POSITIVE_INFINITY;
      const sb = b.seriesSequence ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      return a.title.localeCompare(b.title);
    });
    const first = sorted[0]!;
    const genres = [
      ...new Set(sorted.flatMap((b) => b.genres || []).map((g) => g.trim()).filter(Boolean)),
    ];
    const totalDuration = sorted.reduce(
      (sum, b) => sum + (typeof b.duration === 'number' && b.duration > 0 ? b.duration : 0),
      0
    );
    series.push({
      key: `series:${name}`,
      name,
      books: sorted,
      coverItemId: first.id,
      description: stripHtml(first.description) || null,
      genres,
      totalDuration,
      tileColor: seriesTileColor(name),
    });
  }

  series.sort((a, b) => a.name.localeCompare(b.name));
  standalone.sort((a, b) => a.title.localeCompare(b.title));
  return { series, standalone };
}

export default function AudiobookshelfTab() {
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobile = useMediaQuery(MOBILE_MQ) && !isKiosk;
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [entities, setEntities] = useState<HaMediaEntity[]>([]);
  const [libraries, setLibraries] = useState<AbsLibrary[]>([]);
  const [inProgress, setInProgress] = useState<AbsItem[]>([]);
  const [selectedLibId, setSelectedLibId] = useState<string | null>(null);
  const [items, setItems] = useState<AbsItem[]>([]);
  const [available, setAvailable] = useState<AvailableBook[]>([]);
  const [continueFromAudible, setContinueFromAudible] = useState<ContinueFromAudibleItem[]>([]);
  const [copiedTimestampKey, setCopiedTimestampKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [availableLoading, setAvailableLoading] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [playTarget, setPlayTarget] = useState<AbsItem | null>(null);
  const [playBusy, setPlayBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AbsItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** ASINs waiting or in-flight (order preserved). */
  const [downloadQueue, setDownloadQueue] = useState<string[]>([]);
  const [activeDownloadAsin, setActiveDownloadAsin] = useState<string | null>(null);
  const [downloadPercent, setDownloadPercent] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);

  const [selectedSeriesKey, setSelectedSeriesKey] = useState('');
  const [posterTheme, setPosterTheme] = useState<PosterTheme | null>(null);
  const [detailSettleGen, setDetailSettleGen] = useState(0);

  const refreshGenRef = useRef(0);
  const browseGenRef = useRef(0);
  const availableGenRef = useRef(0);
  const pendingPostDownloadRef = useRef(false);
  const pendingExternalRefreshRef = useRef(false);
  /** Saw a liberate/abs-scan job running this session (incl. helper page). */
  const remoteShelfJobSeenRef = useRef(false);
  const handledJobFinishedAtRef = useRef<number | null>(null);
  const liberateKickRef = useRef(false);
  const downloadQueueRef = useRef<string[]>([]);
  const batchInFlightRef = useRef<string[]>([]);
  const selectedLibIdRef = useRef<string | null>(null);
  const contentLibIdRef = useRef<string | null>(null);
  selectedLibIdRef.current = selectedLibId;
  downloadQueueRef.current = downloadQueue;

  const contentLibIdRaw = useSelectionContentGate(selectedLibId || '');
  const contentLibId = contentLibIdRaw || null;
  contentLibIdRef.current = contentLibId;
  const contentSeriesKey = useSelectionContentGate(selectedSeriesKey);
  const interactionGated = Boolean(
    (selectedLibId && selectedLibId !== contentLibId) ||
      (selectedSeriesKey && selectedSeriesKey !== contentSeriesKey)
  );
  useInteractionPause(interactionGated);

  const allowlist = cfg?.homeAssistant?.mediaPlayers || [];

  const castTargets = useMemo(() => {
    const list = (entities || []).filter((e) => {
      if (e.domain !== 'media_player' || e.unavailable) return false;
      return mediaPlayerVisibleInControls(
        e.entity_id,
        allowlist,
        e.attributes?.friendly_name || e.name,
        e.attributes?.device_class
      );
    });
    return [...list].sort((a, b) => {
      const ta = mediaPlayerCategoryTier(
        categorizeMediaPlayer(
          a.entity_id,
          a.attributes?.friendly_name || a.name,
          a.attributes?.device_class
        )
      );
      const tb = mediaPlayerCategoryTier(
        categorizeMediaPlayer(
          b.entity_id,
          b.attributes?.friendly_name || b.name,
          b.attributes?.device_class
        )
      );
      if (ta !== tb) return ta - tb;
      return mediaDeviceLabel(a).localeCompare(mediaDeviceLabel(b));
    });
  }, [entities, allowlist]);

  const { series: seriesGroups, standalone } = useMemo(() => groupAbsBySeries(items), [items]);

  const absAsins = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.asin) set.add(String(item.asin).toUpperCase());
    }
    return set;
  }, [items]);

  /** Available = Audible titles not in ABS and not already on Continue from Audible. */
  const continueAsins = useMemo(() => {
    const set = new Set<string>();
    for (const item of continueFromAudible) {
      if (item.asin) set.add(String(item.asin).toUpperCase());
    }
    return set;
  }, [continueFromAudible]);

  const availableFiltered = useMemo(
    () =>
      available.filter((b) => {
        const asin = String(b.asin || '').toUpperCase();
        if (!asin) return false;
        if (absAsins.has(asin)) return false;
        if (continueAsins.has(asin)) return false;
        return true;
      }),
    [available, absAsins, continueAsins]
  );

  const openSeries = seriesGroups.find((s) => s.key === contentSeriesKey) || null;
  const selectedSeries = seriesGroups.find((s) => s.key === selectedSeriesKey) || null;
  const seriesDrawerOpen = Boolean(selectedSeriesKey);

  const loadLibrary = async (libraryId: string, opts?: { quiet?: boolean }) => {
    const gen = ++browseGenRef.current;
    if (!opts?.quiet) setBrowseLoading(true);
    try {
      const all: AbsItem[] = [];
      let page = 0;
      let total = Number.POSITIVE_INFINITY;
      while (all.length < total && page < 50) {
        const data = await api<{ results: AbsItem[]; total: number; page: number }>(
          `/api/audiobookshelf/libraries/${encodeURIComponent(libraryId)}/items?limit=${FETCH_PAGE_SIZE}&page=${page}`
        );
        if (gen !== browseGenRef.current) return;
        const batch = data.results || [];
        all.push(...batch);
        total = data.total || all.length;
        if (!batch.length) break;
        page += 1;
      }
      if (gen !== browseGenRef.current) return;
      setItems(all);
    } catch (err) {
      if (gen !== browseGenRef.current) return;
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === browseGenRef.current && !opts?.quiet) setBrowseLoading(false);
    }
  };

  const loadAvailable = async (refresh = false) => {
    const gen = ++availableGenRef.current;
    if (refresh) setAvailableLoading(true);
    try {
      const qs = refresh ? '?refresh=1' : '';
      const [data, progress] = await Promise.all([
        api<{ available?: AvailableBook[]; books?: AvailableBook[] }>(
          `/api/audible-sync/library${qs}`
        ),
        api<{ items: ContinueFromAudibleItem[] }>('/api/audible-sync/progress').catch(() => ({
          items: [] as ContinueFromAudibleItem[],
        })),
      ]);
      if (gen !== availableGenRef.current) return;
      setAvailable(data.books || []);
      setContinueFromAudible(progress.items || []);
    } catch (err) {
      if (gen !== availableGenRef.current) return;
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === availableGenRef.current) setAvailableLoading(false);
    }
  };

  const loadContinueFromAudible = async () => {
    try {
      const progress = await api<{ items: ContinueFromAudibleItem[] }>(
        '/api/audible-sync/progress'
      );
      setContinueFromAudible(progress.items || []);
    } catch {
      /* ignore */
    }
  };

  const pollSyncStatus = async () => {
    try {
      const st = await api<SyncStatus>('/api/audible-sync/status');
      setSyncStatus(st);
      if (st.running && isShelfMutatingJob(st)) {
        remoteShelfJobSeenRef.current = true;
      }
      if (st.running) {
        const current = st.progress?.current || null;
        if (current) setActiveDownloadAsin(current);
        setDownloadPercent(liberateProgressPercent(st));
      }
      return st;
    } catch {
      return null;
    }
  };

  const selectLibrary = (libraryId: string) => {
    if (selectedLibIdRef.current === libraryId) return;
    setSelectedLibId(libraryId);
  };

  const refresh = async (isInitial = false) => {
    if (!isInitial && isInteractionPaused()) return;
    const gen = ++refreshGenRef.current;
    try {
      const config = await api<ServicesConfig>('/api/health/config');
      if (gen !== refreshGenRef.current) return;
      setCfg(config);
      const [libs, progress, ha] = await Promise.all([
        api<{ libraries: AbsLibrary[] }>('/api/audiobookshelf/libraries'),
        api<{ items: AbsItem[] }>('/api/audiobookshelf/me/in-progress').catch(() => ({
          items: [] as AbsItem[],
        })),
        api<{ entities: HaMediaEntity[] }>('/api/ha/entities').catch(() => ({
          entities: [] as HaMediaEntity[],
        })),
      ]);
      if (gen !== refreshGenRef.current) return;
      const nextLibs = libs.libraries || [];
      setLibraries(nextLibs);
      setInProgress(progress.items || []);
      setEntities(ha.entities || []);
      setError('');

      if (nextLibs.length) {
        const stillValid =
          selectedLibIdRef.current &&
          nextLibs.some((l) => l.id === selectedLibIdRef.current);
        if (!stillValid) {
          setSelectedLibId(nextLibs[0]!.id);
        }
      } else if (selectedLibIdRef.current) {
        setSelectedLibId(null);
        setItems([]);
      }

      // Only pull Audible library on first paint — silent polls must not stomp a
      // post-download refresh=1 with a stale cached export.
      if (isInitial) void loadAvailable(true);
      else void loadContinueFromAudible();
      void pollSyncStatus();
    } catch (err) {
      if (gen !== refreshGenRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isInitial && gen === refreshGenRef.current) setLoading(false);
    }
  };

  const refreshAbsAfterDownload = async (expectAsins: string[]) => {
    const libId = contentLibIdRef.current;
    const want = new Set(expectAsins.map((a) => a.toUpperCase()).filter(Boolean));
    const attempts = want.size ? 8 : 3;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (libId) await loadLibrary(libId, { quiet: true });
      // Read latest items via a fresh fetch when possible — loadLibrary updates state async.
      if (libId && want.size) {
        try {
          const data = await api<{ results: AbsItem[]; total: number }>(
            `/api/audiobookshelf/libraries/${encodeURIComponent(libId)}/items?limit=${FETCH_PAGE_SIZE}&page=0`
          );
          const found = new Set(
            (data.results || [])
              .map((r) => String(r.asin || '').toUpperCase())
              .filter(Boolean)
          );
          const allHere = [...want].every((a) => found.has(a));
          if (allHere || attempt >= attempts - 1) break;
        } catch {
          /* keep retrying */
        }
      } else if (!want.size) {
        break;
      }
      await sleep(1500);
    }
    try {
      const progress = await api<{ items: AbsItem[] }>('/api/audiobookshelf/me/in-progress');
      setInProgress(progress.items || []);
    } catch {
      /* ignore */
    }
  };

  const runPostDownloadRefresh = async (completedAsins: string[] = []) => {
    pendingPostDownloadRef.current = false;
    pendingExternalRefreshRef.current = false;
    setDownloadPercent(100);
    await loadAvailable(true);
    await refreshAbsAfterDownload(completedAsins);
    if (completedAsins.length) {
      try {
        await api('/api/audible-sync/apply-progress', {
          method: 'POST',
          body: JSON.stringify({ asins: completedAsins }),
        });
        await loadContinueFromAudible();
        const progress = await api<{ items: AbsItem[] }>('/api/audiobookshelf/me/in-progress');
        setInProgress(progress.items || []);
      } catch {
        /* progress apply is best-effort */
      }
    } else {
      await loadContinueFromAudible();
    }
    setActiveDownloadAsin(null);
    setDownloadPercent(0);
  };

  const finishLiberateBatch = async (st: SyncStatus | null) => {
    const finished = batchInFlightRef.current.slice();
    if (!finished.length) return;
    batchInFlightRef.current = [];

    const finishedSet = new Set(finished);
    setDownloadQueue((q) => q.filter((a) => !finishedSet.has(a)));
    downloadQueueRef.current = downloadQueueRef.current.filter((a) => !finishedSet.has(a));

    const succeeded = syncSucceededAsins(st, finished);
    const failed = syncFailedAsins(st, finished);
    if (failed.length) {
      const n = failed.length;
      setMsg(
        n === 1
          ? 'Download failed (decrypt error). Book stays in Available — try again later.'
          : `${n} downloads failed (decrypt error). Those books stay in Available.`
      );
    } else if (succeeded.length) {
      setMsg(
        succeeded.length === 1
          ? 'Download complete — refreshing library…'
          : `${succeeded.length} downloads complete — refreshing library…`
      );
    }
    await runPostDownloadRefresh(succeeded);
    liberateKickRef.current = false;
    void kickDownloadQueue();
  };

  const pageReady = usePageEnterGate();
  useMountAfterInteraction(() => {
    void refresh(true);
    return () => {
      refreshGenRef.current += 1;
      browseGenRef.current += 1;
      availableGenRef.current += 1;
    };
  });

  useEffect(() => {
    if (!pageReady) return;
    const id = setInterval(() => {
      if (isInteractionPaused()) return;
      void refresh(false);
    }, 30000);
    return () => clearInterval(id);
  }, [pageReady]);

  useEffect(() => {
    if (!contentLibId) {
      setItems([]);
      return;
    }
    void loadLibrary(contentLibId);
    return () => {
      browseGenRef.current += 1;
    };
  }, [contentLibId]);

  useEffect(() => {
    if (!pageReady) return;
    // Always watch audible-sync status so helper-page (:13379) liberates refresh the shelf.
    // Keep polling through selection gates; only defer the heavy library reload.
    const id = setInterval(() => {
      void pollSyncStatus().then(async (st) => {
        if (!st) return;
        if (st.running) {
          if (isShelfMutatingJob(st)) remoteShelfJobSeenRef.current = true;
          const current = st.progress?.current || activeDownloadAsin;
          if (current) setActiveDownloadAsin(current);
          if (
            batchInFlightRef.current.length ||
            downloadQueueRef.current.length ||
            isShelfMutatingJob(st)
          ) {
            setDownloadPercent(liberateProgressPercent(st));
          }
          return;
        }

        const localBatch = batchInFlightRef.current.slice();
        if (localBatch.length) {
          if (isInteractionPaused()) {
            pendingPostDownloadRef.current = true;
            return;
          }
          await finishLiberateBatch(st);
          remoteShelfJobSeenRef.current = false;
          return;
        }

        if (remoteShelfJobSeenRef.current && isShelfMutatingJob(st)) {
          const finishedAt = typeof st.finishedAt === 'number' ? st.finishedAt : 0;
          if (finishedAt && handledJobFinishedAtRef.current === finishedAt) {
            remoteShelfJobSeenRef.current = false;
          } else {
            if (finishedAt) handledJobFinishedAtRef.current = finishedAt;
            remoteShelfJobSeenRef.current = false;
            if (isInteractionPaused()) {
              pendingExternalRefreshRef.current = true;
              return;
            }
            const succeeded = syncSucceededAsins(st, []);
            if (!syncJobFailed(st) || succeeded.length) {
              setMsg(
                succeeded.length === 1
                  ? 'Download complete — refreshing library…'
                  : succeeded.length > 1
                    ? `${succeeded.length} downloads complete — refreshing library…`
                    : 'Library updated — refreshing…'
              );
            }
            await runPostDownloadRefresh(succeeded);
          }
        }

        if (!isInteractionPaused() && downloadQueueRef.current.length) {
          void kickDownloadQueue();
        }
      });
    }, 1500);
    return () => clearInterval(id);
  }, [pageReady]);

  useEffect(() => {
    if (interactionGated) return;
    if (pendingPostDownloadRef.current) {
      pendingPostDownloadRef.current = false;
      if (!batchInFlightRef.current.length) {
        liberateKickRef.current = false;
        void kickDownloadQueue();
      } else {
        void pollSyncStatus().then((st) => finishLiberateBatch(st));
        return;
      }
    }
    if (!pendingExternalRefreshRef.current) return;
    pendingExternalRefreshRef.current = false;
    void pollSyncStatus().then(async (st) => {
      const succeeded = syncSucceededAsins(st, []);
      await runPostDownloadRefresh(succeeded);
    });
  }, [interactionGated]);

  useEffect(() => {
    // Drop prior theme immediately on selection change — never paint old theme
    // during drawer chrome / content gate (interaction-first: theme last).
    setPosterTheme(null);
  }, [selectedSeriesKey]);

  useEffect(() => {
    if (!contentSeriesKey || !openSeries) return;
    setDetailSettleGen((g) => g + 1);
  }, [contentSeriesKey, openSeries?.coverItemId]);

  const ensureSeriesTheme = async (): Promise<PosterTheme | null> => {
    if (!openSeries) return null;
    // First book in series (sorted) — same idea as Up Next poster sampling.
    const url = coverUrlForItem(openSeries.coverItemId, 240);
    const fromPoster = await themeFromPoster(url).catch(() => null);
    if (fromPoster) return fromPoster;
    // White/low-sat covers often lack a strong accent bucket; artwork path uses mean ink.
    return themeFromArtwork(url).catch(() => null);
  };

  useLatePosterShellTheme({
    settleGen: detailSettleGen,
    itemId: openSeries?.key || '',
    ensureTheme: ensureSeriesTheme,
    setPosterTheme,
    setContentTheme: () => {},
  });

  // Theme tokens only after late poster settle — no interim tile-color paint on selection frames.
  const stageStyle = useMemo(
    () => (posterTheme ? (themeToStageCssVars(posterTheme) as CSSProperties) : undefined),
    [posterTheme]
  );

  const requestPlay = (item: AbsItem) => {
    if (castTargets.length === 1) {
      void playOn(item, castTargets[0]!.entity_id);
      return;
    }
    if (!castTargets.length) {
      setMsg('No castable speakers or displays found in Home Assistant');
      return;
    }
    setPlayTarget(item);
  };

  const playOn = async (item: AbsItem, entityId: string) => {
    setPlayBusy(true);
    setMsg('');
    try {
      const r = await api<{
        ok: boolean;
        title?: string;
        currentTime?: number;
        progressSync?: boolean;
      }>('/api/audiobookshelf/play', {
        method: 'POST',
        body: JSON.stringify({ itemId: item.id, entityId }),
      });
      const where = castTargets.find((t) => t.entity_id === entityId);
      const resumeHint =
        typeof r.currentTime === 'number' && r.currentTime >= 30
          ? ` (resumed ~${Math.floor(r.currentTime / 60)}m)`
          : '';
      setMsg(
        `Playing “${r.title || item.title}” on ${where ? mediaDeviceLabel(where) : entityId}${resumeHint}`
      );
      setPlayTarget(null);
      void refresh(false);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setPlayBusy(false);
    }
  };

  const kickDownloadQueue = async () => {
    if (liberateKickRef.current) return;
    if (isInteractionPaused()) return;
    if (batchInFlightRef.current.length) return;
    const pending = downloadQueueRef.current;
    if (!pending.length) return;
    const st = await pollSyncStatus();
    if (st?.running) return;

    liberateKickRef.current = true;
    const batch = [...pending];
    batchInFlightRef.current = batch;
    setActiveDownloadAsin(batch[0] || null);
    setDownloadPercent(8);
    setMsg(
      batch.length === 1 ? 'Starting download…' : `Starting download of ${batch.length} books…`
    );
    try {
      await api('/api/audible-sync/liberate', {
        method: 'POST',
        body: JSON.stringify({ asins: batch }),
      });
      const next = await pollSyncStatus();
      if (!next?.running) {
        await finishLiberateBatch(next);
      }
      // else poll interval owns completion
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
      const failed = new Set(batch);
      setDownloadQueue((q) => q.filter((a) => !failed.has(a)));
      downloadQueueRef.current = downloadQueueRef.current.filter((a) => !failed.has(a));
      batchInFlightRef.current = [];
      setActiveDownloadAsin(null);
      setDownloadPercent(0);
      liberateKickRef.current = false;
    }
  };

  const downloadBook = (book: AvailableBook) => {
    if (!book.asin) return;
    if (downloadQueueRef.current.includes(book.asin)) return;
    if (absAsins.has(String(book.asin).toUpperCase())) return;

    const next = [...downloadQueueRef.current, book.asin];
    downloadQueueRef.current = next;
    setDownloadQueue(next);
    setMsg(`Queued “${book.title}”`);
    void kickDownloadQueue();
  };

  const syncBusy = Boolean(syncStatus?.running) || downloadQueue.length > 0;

  const syncAudible = async () => {
    if (syncBusy) return;
    setMsg('Syncing Audible library…');
    remoteShelfJobSeenRef.current = true;
    try {
      await api('/api/audible-sync/scan', { method: 'POST', body: '{}' });
      const st = await pollSyncStatus();
      if (!st?.running) {
        remoteShelfJobSeenRef.current = false;
        setMsg('Audible sync complete — refreshing Available…');
        await loadAvailable(true);
      }
    } catch (err) {
      remoteShelfJobSeenRef.current = false;
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const downloadAllNew = async () => {
    if (syncBusy) return;
    setMsg('Starting download of all new books…');
    remoteShelfJobSeenRef.current = true;
    try {
      await api('/api/audible-sync/liberate', {
        method: 'POST',
        body: JSON.stringify({ all: true }),
      });
      const st = await pollSyncStatus();
      if (!st?.running) {
        remoteShelfJobSeenRef.current = false;
        const succeeded = syncSucceededAsins(st, []);
        setMsg('Download finished — refreshing library…');
        await runPostDownloadRefresh(succeeded);
      }
    } catch (err) {
      remoteShelfJobSeenRef.current = false;
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const refreshShelf = async () => {
    if (syncBusy) return;
    setMsg('Scanning Audiobookshelf…');
    remoteShelfJobSeenRef.current = true;
    try {
      await api('/api/audible-sync/abs-scan', { method: 'POST', body: '{}' });
      const st = await pollSyncStatus();
      if (!st?.running) {
        remoteShelfJobSeenRef.current = false;
        setMsg('Shelf scan complete — refreshing…');
        await refresh(false);
        await loadAvailable(true);
      }
    } catch (err) {
      remoteShelfJobSeenRef.current = false;
      setMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleteBusy) return;
    const item = deleteTarget;
    setDeleteBusy(true);
    setMsg('');
    try {
      await api(`/api/audiobookshelf/items/${encodeURIComponent(item.id)}?hard=1`, {
        method: 'DELETE',
      });
      setDeleteTarget(null);
      setMsg(`Deleted “${item.title}” (files removed)`);
      const nextItems = items.filter((b) => b.id !== item.id);
      setItems(nextItems);
      setInProgress((prev) => prev.filter((b) => b.id !== item.id));
      const seriesName = (item.seriesName || '').trim();
      if (
        seriesName &&
        selectedSeriesKey === `series:${seriesName}` &&
        !nextItems.some((b) => (b.seriesName || '').trim() === seriesName)
      ) {
        setSelectedSeriesKey('');
      }
      const libId = contentLibIdRef.current;
      if (libId) void loadLibrary(libId, { quiet: true });
      void loadAvailable(true);
      void refresh(false);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleteBusy(false);
    }
  };

  const closeSeriesDrawer = () => setSelectedSeriesKey('');

  const selectedLib = libraries.find((l) => l.id === selectedLibId) || null;
  const contentLib = libraries.find((l) => l.id === contentLibId) || null;
  const browseLib = contentLib || selectedLib;
  const showRoots = libraries.length > 1;
  const selectionPending = Boolean(selectedLibId && selectedLibId !== contentLibId);
  const seriesPending = Boolean(selectedSeriesKey && selectedSeriesKey !== contentSeriesKey);
  const showSeriesLoader = seriesDrawerOpen && (seriesPending || !openSeries);

  const catalogTiles = useMemo(() => {
    type Tile =
      | { kind: 'series'; group: AbsSeriesGroup }
      | { kind: 'book'; item: AbsItem };
    const tiles: Tile[] = [
      ...seriesGroups.map((group) => ({ kind: 'series' as const, group })),
      ...standalone.map((item) => ({ kind: 'book' as const, item })),
    ];
    tiles.sort((a, b) => {
      const an = a.kind === 'series' ? a.group.name : a.item.title;
      const bn = b.kind === 'series' ? b.group.name : b.item.title;
      return an.localeCompare(bn);
    });
    return tiles;
  }, [seriesGroups, standalone]);

  return (
    <Reveal className="stack jellyfin-hub jellyfin-hub--books abs-hub">
      {error ? <p className="error">{error}</p> : null}
      {msg ? <p className="muted">{msg}</p> : null}
      {syncStatus?.running || downloadQueue.length ? (
        <p className="muted abs-hub__sync">
          {syncStatus?.running
            ? `Downloading${syncStatus.progress?.label ? `: ${syncStatus.progress.label}` : '…'}`
            : `Queued: ${downloadQueue.length}`}
          {syncStatus?.running && downloadPercent ? ` · ${downloadPercent}%` : ''}
        </p>
      ) : null}

      <div className="abs-hub__lede-row row">
        <p className="muted abs-hub__lede">
          Quick glance from Audiobookshelf
          {' · '}
          {cfg?.urls?.audibleSync ? (
          <a
            href={cfg.urls.audibleSync}
            target="_blank"
            rel="noreferrer"
          >
            Audible sync (LAN)
          </a>
          ) : null}
        </p>
        <div className="abs-hub__actions row">
          <Button size="small" disabled={syncBusy || loading} onClick={() => void syncAudible()}>
            Sync Audible
          </Button>
          <Button size="small" disabled={syncBusy || loading} onClick={() => void downloadAllNew()}>
            Download new
          </Button>
          <Button size="small" disabled={syncBusy || loading} onClick={() => void refreshShelf()}>
            Refresh
          </Button>
        </div>
      </div>

      {loading ? (
        <Loader label="Loading Audiobookshelf…" />
      ) : (
        <div className={`abs-layout${seriesDrawerOpen ? ' abs-layout--drawer-open' : ''}`}>
          <div className="abs-main stack">
            {inProgress.length ? (
              <section className="abs-section">
                <h3 className="section-title">Continue</h3>
                <div className="media-strip jellyfin-hub__strip abs-strip--glance">
                  {inProgress.map((item) => {
                    const pct = formatProgressLabel(item);
                    const exact =
                      typeof item.currentTime === 'number' && item.currentTime > 0
                        ? formatExactTimestamp(item.currentTime)
                        : null;
                    const copyKey = `abs:${item.id}`;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="media-chip jellyfin-hub__chip abs-chip--glance"
                        onClick={() => requestPlay(item)}
                      >
                        <div className="abs-tile__art">
                          <ResponsiveImg
                            className="abs-book-cover"
                            src={coverUrlForItem(item.id, 120)}
                            preset="absCoverMd"
                            alt=""
                            width={120}
                            height={120}
                          />
                          <DeleteIconBtn
                            disabled={deleteBusy}
                            onClick={() => setDeleteTarget(item)}
                          />
                        </div>
                        <span>
                          {item.title}
                          {pct ? ` · ${pct}` : ''}
                        </span>
                        {exact ? (
                          <span className="abs-exact-time row">
                            <span className="abs-exact-time__val" title="Exact position">
                              {exact}
                            </span>
                            <CopyTimestampControl
                              title="Copy timestamp for Audible"
                              label={copiedTimestampKey === copyKey ? 'Copied' : 'Copy'}
                              onCopy={() => {
                                void copyTimestamp(exact).then((ok) => {
                                  if (ok) {
                                    setCopiedTimestampKey(copyKey);
                                    window.setTimeout(() => setCopiedTimestampKey(null), 1500);
                                  }
                                });
                              }}
                            />
                          </span>
                        ) : null}
                        {pct ? (
                          <span
                            className="abs-progress"
                            aria-hidden
                            style={
                              {
                                ['--abs-p']: `${pct.replace('%', '')}%`,
                              } as CSSProperties
                            }
                          />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {continueFromAudible.length ? (
              <section className="abs-section">
                <h3 className="section-title">Continue from Audible</h3>
                <p className="muted abs-section__hint">
                  Progress detected from the Audible app. Download to apply it on the bookshelf.
                </p>
                <div className="jellyfin-hub__grid jellyfin-hub__grid--abs-glance">
                  {continueFromAudible.map((book) => {
                    const queued = downloadQueue.includes(book.asin);
                    const active = activeDownloadAsin === book.asin;
                    const cover = optimizedMediaUrl(book.coverUrl, 160);
                    const pct = active ? downloadPercent : 0;
                    const exact = book.timestamp || formatExactTimestamp(book.currentTimeSec);
                    return (
                      <div
                        key={book.asin}
                        className={`jellyfin-hub__tile abs-tile--glance abs-tile--available abs-tile--continue${
                          queued ? ' abs-tile--queued' : ''
                        }`}
                      >
                        <button
                          type="button"
                          className="abs-tile__remove"
                          aria-label={`Remove ${book.title} from Continue from Audible`}
                          title="Remove"
                          disabled={queued || active}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            void (async () => {
                              try {
                                await api(
                                  `/api/audible-sync/progress/${encodeURIComponent(book.asin)}/dismiss`,
                                  {
                                    method: 'POST',
                                    body: JSON.stringify({ title: book.title }),
                                  }
                                );
                                setContinueFromAudible((prev) =>
                                  prev.filter((b) => b.asin !== book.asin)
                                );
                              } catch {
                                /* keep row */
                              }
                            })();
                          }}
                        >
                          ×
                        </button>
                        <button
                          type="button"
                          className="abs-tile__hit"
                          disabled={queued}
                          onClick={() =>
                            downloadBook({
                              asin: book.asin,
                              title: book.title,
                              author: book.author,
                              liberated: false,
                              seriesName: null,
                              seriesSequence: null,
                              description: null,
                              genres: [],
                              lengthInMinutes:
                                book.durationSec != null
                                  ? Math.round(book.durationSec / 60)
                                  : null,
                              narrator: null,
                              coverUrl: book.coverUrl,
                            })
                          }
                        >
                        <div className="abs-tile__art">
                          {cover ? (
                            <ResponsiveImg
                              className="abs-book-cover"
                              src={cover}
                              preset="absCoverLg"
                              alt=""
                              width={160}
                              height={160}
                            />
                          ) : (
                            <div className="abs-book-cover abs-book-cover--ph" />
                          )}
                          {active ? (
                            <DownloadRing percent={pct} />
                          ) : queued ? (
                            <div className="abs-dl-queued" aria-hidden>
                              <span className="abs-dl-queued__label">Queued</span>
                            </div>
                          ) : (
                            <div className="abs-dl-icon" aria-hidden>
                              <svg viewBox="0 0 24 24" width="40" height="40">
                                <path
                                  fill="currentColor"
                                  d="M12 3a1 1 0 0 1 1 1v9.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42L11 13.59V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z"
                                />
                              </svg>
                            </div>
                          )}
                        </div>
                        <span className="abs-tile__title">{book.title}</span>
                        <span className="abs-tile__meta muted">
                          {active ? `${pct}%` : queued ? 'Queued' : exact}
                        </span>
                        {!active && !queued && exact ? (
                          <span className="abs-exact-time row">
                            <CopyTimestampControl
                              title="Copy timestamp"
                              label={
                                copiedTimestampKey === `audible:${book.asin}`
                                  ? 'Copied'
                                  : 'Copy time'
                              }
                              onCopy={() => {
                                void copyTimestamp(exact).then((ok) => {
                                  if (ok) {
                                    setCopiedTimestampKey(`audible:${book.asin}`);
                                    window.setTimeout(() => setCopiedTimestampKey(null), 1500);
                                  }
                                });
                              }}
                            />
                          </span>
                        ) : null}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            <section className="abs-section">
              <h3 className="section-title">
                Audiobooks
                {showRoots && browseLib ? ` · ${browseLib.name}` : ''}
              </h3>
              {showRoots ? (
                <div className="jellyfin-hub__roots row">
                  {libraries.map((lib) => (
                    <button
                      key={lib.id}
                      type="button"
                      className={`jellyfin-hub__root${selectedLibId === lib.id ? ' jellyfin-hub__root--active' : ''}`}
                      onClick={() => selectLibrary(lib.id)}
                    >
                      {lib.name}
                    </button>
                  ))}
                </div>
              ) : null}

              {!libraries.length ? (
                <p className="muted">
                  No libraries found. Set AUDIOBOOKSHELF_URL and AUDIOBOOKSHELF_API_KEY in .env.
                </p>
              ) : null}

              {browseLib ? (
                <div className="jellyfin-hub__browse">
                  {browseLoading || selectionPending ? (
                    <div className="jellyfin-hub__browse-mask">
                      <Loader label="Loading library…" />
                    </div>
                  ) : null}
                  {!browseLoading && !selectionPending && !catalogTiles.length ? (
                    <p className="muted">No items in this library.</p>
                  ) : null}
                  <div
                    className={`jellyfin-hub__grid jellyfin-hub__grid--abs-glance${
                      browseLoading || selectionPending ? ' jellyfin-hub__grid--dim' : ''
                    }`}
                  >
                    {catalogTiles.map((tile) =>
                      tile.kind === 'series' ? (
                        <button
                          key={tile.group.key}
                          type="button"
                          className={`jellyfin-hub__tile abs-tile--glance abs-tile--series${
                            selectedSeriesKey === tile.group.key ? ' jellyfin-hub__tile--active' : ''
                          }`}
                          onClick={() => setSelectedSeriesKey(tile.group.key)}
                        >
                          <div className="abs-tile__art">
                            <SeriesCoverCollage
                              bookIds={tile.group.books.map((b) => b.id)}
                              max={4}
                              width={120}
                            />
                            <div className="abs-tile__face">
                              <span className="abs-tile__title">{tile.group.name}</span>
                              <span className="abs-tile__meta">
                                {tile.group.books.length} book
                                {tile.group.books.length === 1 ? '' : 's'}
                              </span>
                            </div>
                          </div>
                        </button>
                      ) : (
                        <button
                          key={tile.item.id}
                          type="button"
                          className="jellyfin-hub__tile abs-tile--glance"
                          onClick={() => requestPlay(tile.item)}
                        >
                          <div className="abs-tile__art">
                            <ResponsiveImg
                              className="abs-book-cover"
                              src={coverUrlForItem(tile.item.id, 160)}
                              preset="absCoverLg"
                              alt=""
                              width={160}
                              height={160}
                            />
                            <DeleteIconBtn
                              disabled={deleteBusy}
                              onClick={() => setDeleteTarget(tile.item)}
                            />
                          </div>
                          <span className="abs-tile__title">{tile.item.title}</span>
                          {tile.item.author ? (
                            <span className="abs-tile__meta muted">{tile.item.author}</span>
                          ) : null}
                        </button>
                      )
                    )}
                  </div>
                </div>
              ) : null}
            </section>

            <section className="abs-section">
              <div className="abs-section__head row">
                <h3 className="section-title">Available</h3>
              </div>
              {availableLoading && !availableFiltered.length ? (
                <Loader label="Loading Audible library…" />
              ) : null}
              {!availableLoading && !availableFiltered.length ? (
                <p className="muted">No titles missing from Audiobookshelf (or sync unavailable).</p>
              ) : null}
              <div
                className={`jellyfin-hub__grid jellyfin-hub__grid--abs-glance${
                  availableLoading ? ' jellyfin-hub__grid--dim' : ''
                }`}
              >
                {availableFiltered.map((book) => {
                  const queued = downloadQueue.includes(book.asin);
                  const active = activeDownloadAsin === book.asin;
                  const cover = optimizedMediaUrl(book.coverUrl, 160);
                  const pct = active ? downloadPercent : 0;
                  return (
                    <button
                      key={book.asin}
                      type="button"
                      className={`jellyfin-hub__tile abs-tile--glance abs-tile--available${
                        queued ? ' abs-tile--queued' : ''
                      }`}
                      disabled={queued}
                      onClick={() => downloadBook(book)}
                    >
                      <div className="abs-tile__art">
                        {cover ? (
                          <ResponsiveImg
                            className="abs-book-cover"
                            src={cover}
                            preset="absCoverLg"
                            alt=""
                            width={160}
                            height={160}
                          />
                        ) : (
                          <div className="abs-book-cover abs-book-cover--ph" />
                        )}
                        {active ? (
                          <DownloadRing percent={pct} />
                        ) : queued ? (
                          <div className="abs-dl-queued" aria-hidden>
                            <span className="abs-dl-queued__label">Queued</span>
                          </div>
                        ) : (
                          <div className="abs-dl-icon" aria-hidden>
                            <svg viewBox="0 0 24 24" width="40" height="40">
                              <path
                                fill="currentColor"
                                d="M12 3a1 1 0 0 1 1 1v9.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42L11 13.59V4a1 1 0 0 1 1-1Zm-7 14a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z"
                              />
                            </svg>
                          </div>
                        )}
                      </div>
                      <span className="abs-tile__title">{book.title}</span>
                      <span className="abs-tile__meta muted">
                        {active
                          ? `${pct}%`
                          : queued
                            ? 'Queued'
                            : book.seriesName
                              ? book.seriesName
                              : book.author || 'Download'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          <div
            className={[
              'abs-series-drawer',
              isMobile ? 'abs-series-drawer--mobile' : 'abs-series-drawer--half',
              seriesDrawerOpen ? 'abs-series-drawer--open' : '',
              posterTheme ? 'abs-series-drawer--themed' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={stageStyle}
            aria-hidden={!seriesDrawerOpen}
          >
            <div className="abs-series-drawer__chrome">
              <button
                type="button"
                className="abs-series-drawer__close"
                onClick={closeSeriesDrawer}
                aria-label="Close series"
              >
                Close
              </button>
            </div>
            {showSeriesLoader ? (
              <div className="abs-series-drawer__mask">
                <Loader label="Loading series…" />
              </div>
            ) : null}
            {openSeries && !seriesPending ? (
              <ScrollJumpPane
                className="scroll-jump--fill abs-series-drawer__scroll"
                disableJumps={isMobile}
              >
                <Reveal key={openSeries.key} className="abs-series-drawer__body">
                  {openSeries.books.length ? (
                    <SeriesCoverCollage
                      bookIds={openSeries.books.map((b) => b.id)}
                      max={8}
                      width={160}
                    />
                  ) : null}
                  <header className="abs-series-drawer__header">
                    <h2 className="abs-series-drawer__title">{openSeries.name}</h2>
                  </header>
                  {openSeries.description ? (
                    <p className="abs-series-drawer__summary">{openSeries.description}</p>
                  ) : null}
                  <div className="abs-series-drawer__meta muted">
                    {openSeries.genres.length ? (
                      <span className="abs-series-drawer__genres">
                        {openSeries.genres.slice(0, 4).join(' · ')}
                      </span>
                    ) : null}
                    {openSeries.totalDuration > 0 ? (
                      <span className="abs-series-drawer__time">
                        {openSeries.genres.length ? ' · ' : ''}
                        {formatListenTime(openSeries.totalDuration)} total
                      </span>
                    ) : null}
                  </div>
                  <div className="jellyfin-hub__grid jellyfin-hub__grid--abs-series">
                    {openSeries.books.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="jellyfin-hub__tile"
                        onClick={() => requestPlay(item)}
                      >
                        <div className="abs-tile__art">
                          <ResponsiveImg
                            className="abs-book-cover"
                            src={coverUrlForItem(item.id, 200)}
                            widths={[120, 240, 360]}
                            sizes="200px"
                            alt=""
                            width={200}
                            height={200}
                          />
                          <DeleteIconBtn
                            disabled={deleteBusy}
                            onClick={() => setDeleteTarget(item)}
                          />
                        </div>
                        <span>
                          {item.seriesSequence != null ? `#${item.seriesSequence} · ` : ''}
                          {item.title}
                        </span>
                      </button>
                    ))}
                  </div>
                </Reveal>
              </ScrollJumpPane>
            ) : selectedSeries && seriesPending ? (
              <div className="abs-series-drawer__body abs-series-drawer__body--pending">
                <h2 className="abs-series-drawer__title">{selectedSeries.name}</h2>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {playTarget ? (
        <div
          className="jellyfin-hub__modal"
          role="dialog"
          aria-modal="true"
          aria-label="Play on device"
          onClick={() => !playBusy && setPlayTarget(null)}
        >
          <div className="jellyfin-hub__modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Play on…</h3>
            <p className="muted">
              {playTarget.title}
              {playTarget.author ? ` — ${playTarget.author}` : ''}
            </p>
            <ScrollJumpPane
              className="scroll-jump--modal jellyfin-hub__modal-scroll"
              disableJumps={isMobile}
            >
              <div className="jellyfin-hub__modal-list">
                {castTargets.map((t) => (
                  <Button
                    key={t.entity_id}
                    className="jellyfin-hub__modal-target"
                    disabled={playBusy}
                    onClick={() => void playOn(playTarget, t.entity_id)}
                  >
                    {mediaDeviceLabel(t)}
                  </Button>
                ))}
              </div>
            </ScrollJumpPane>
            <div className="row jellyfin-hub__modal-actions">
              <Button disabled={playBusy} onClick={() => setPlayTarget(null)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <div
          className="jellyfin-hub__modal"
          role="dialog"
          aria-modal="true"
          aria-label="Delete audiobook"
          onClick={() => !deleteBusy && setDeleteTarget(null)}
        >
          <div className="jellyfin-hub__modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Delete audiobook?</h3>
            <p className="muted">
              Remove “{deleteTarget.title}”
              {deleteTarget.author ? ` — ${deleteTarget.author}` : ''} from Audiobookshelf and delete
              the downloaded files from disk. This cannot be undone.
            </p>
            <div className="row jellyfin-hub__modal-actions">
              <Button disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={deleteBusy}
                onClick={() => void confirmDelete()}
              >
                {deleteBusy ? 'Deleting…' : 'Delete files'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </Reveal>
  );
}
