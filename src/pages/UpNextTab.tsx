import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import ScrollJumpPane from '../components/ScrollJumpPane';
import ProviderIcon from '../components/ProviderIcon';
import ResponsiveImg from '../components/ResponsiveImg';
import CorkSelect from '../components/CorkSelect';
import TitleSearchModal from '../components/TitleSearchModal';
import EpisodePickerModal from '../components/EpisodePickerModal';
import { api } from '../lib/api';
import type { ServicesConfig } from '../lib/types';
import { themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import {
  afterPaintThenIdle,
  useGatedDetailLoad,
  useInteractionPause,
  useLatePosterShellTheme,
  useMountAfterInteraction,
} from '../lib/interactionPriority';
import { useDetailFabDock } from '../lib/useDetailFabDock';
import { useListDetailStage } from '../lib/useListDetailStage';
import { proxyMediaUrl } from '../lib/mediaUrl';
import {
  pathForUpNextFilter,
  upNextFilterFromPath,
  type UpNextFilter,
} from '../lib/mediaRoutes';
import { isIsoDateTodayPacific } from '../lib/pacificDate';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import { useShellTheme } from '../lib/shellTheme';
import {
  messageForLaunchResult,
  readAndroidTvSessionDevice,
  resolveAndroidTvDevice,
  useAndroidTvLaunch,
  writeAndroidTvSessionDevice,
  type AndroidTvDevicesResponse,
} from '../lib/androidTv';
import {
  messageForRokuLaunchResult,
  readRokuSessionDevice,
  resolveRokuDevice,
  useRokuLaunch,
  writeRokuSessionDevice,
  type RokuDevicesResponse,
} from '../lib/roku';
import { useUpNextLiveSync } from '../lib/upNextLiveSync';
import { pickJellyfinRoomSession, useNowPlayingShell } from '../lib/nowPlaying';
import type { Session } from './jellyfinMediaTypes';
import {
  detailCache,
  ensureUpNextTheme,
  fetchUpNextDetail,
  prefetchUpNextDetails,
  prefetchUpNextNeighbors,
  providerKeyFromName,
  type JellyfinLookup,
  type ProvidersResponse,
  type SearchHit,
  type TitleMeta,
  type UpNextDetailBundle,
  type UpNextFocus,
  type UpNextItem,
} from './upNextMediaShared';

export default function UpNextTab() {
  const navigate = useNavigate();
  const location = useLocation();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobile = useMediaQuery(MOBILE_MQ) && !isKiosk;
  const { setContentTheme } = useShellTheme();
  const filter = upNextFilterFromPath(location.pathname);
  const selectFromQuery = useMemo(() => {
    const raw = new URLSearchParams(location.search).get('select');
    return raw?.trim() || '';
  }, [location.search]);
  const setFilter = (next: UpNextFilter) => {
    navigate(pathForUpNextFilter(next));
  };
  const [active, setActive] = useState<UpNextItem[]>([]);
  const [comingSoon, setComingSoon] = useState<UpNextItem[]>([]);
  const [completed, setCompleted] = useState<UpNextItem[]>([]);
  const [myList, setMyList] = useState<UpNextItem[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  /** Increments once drawer/content for contentId has settled (fab waits on this). */
  const [detailSettleGen, setDetailSettleGen] = useState(0);
  const [reorderMode, setReorderMode] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [titleMeta, setTitleMeta] = useState<TitleMeta | null>(null);
  const [library, setLibrary] = useState<JellyfinLookup | null>(null);
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [posterTheme, setPosterTheme] = useState<PosterTheme | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const { contentId, showStageLoader } = useListDetailStage(selectedId, {
    isMobile,
    listLoading,
    detailLoading,
  });
  const [androidTv, setAndroidTv] = useState<AndroidTvDevicesResponse | null>(null);
  const [roku, setRoku] = useState<RokuDevicesResponse | null>(null);
  const [tvSessionId, setTvSessionId] = useState<string | null>(
    () => readRokuSessionDevice() || readAndroidTvSessionDevice()
  );
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [episodePickerOpen, setEpisodePickerOpen] = useState(false);
  const androidLaunch = useAndroidTvLaunch();
  const rokuLaunch = useRokuLaunch();
  const { setSheetOpen } = useNowPlayingShell();
  const [launchModal, setLaunchModal] = useState<{
    phase: 'busy' | 'error';
    text: string;
  } | null>(null);
  const movedRef = useRef(false);
  const dragId = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const lastRevisionRef = useRef(0);
  const sseSeededRef = useRef(false);
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const loadGenRef = useRef(0);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setEpisodePickerOpen(false);
  }, [selectedId]);

  useEffect(() => {
    if (!isMobile) setDetailOpen(false);
  }, [isMobile]);

  useEffect(() => {
    setDetailOpen(false);
    setReorderMode(false);
  }, [filter]);

  const detailFabDock = useDetailFabDock({
    enabled: isMobile && !reorderMode,
    open: detailOpen,
    selectedId,
    settleGen: detailSettleGen,
    rowAttr: 'data-upnext-id',
  });

  const load = async (_opts?: { silent?: boolean }) => {
    void _opts;
    const gen = ++loadGenRef.current;
    const currentFilter = filterRef.current;

    if (currentFilter === 'mine') {
      const data = await api<{ items: UpNextItem[] }>('/api/my-list');
      if (gen !== loadGenRef.current) return;
      const items = (data.items || []).map((i) => ({ ...i, watched: false }));
      setMyList(items);
      setSelectedId((prev) => {
        if (prev && items.some((i) => i.id === prev)) return prev;
        return items[0]?.id || '';
      });
      setError('');
      afterPaintThenIdle(() => {
        prefetchUpNextDetails(items, items[0]?.id, 'my-list');
      }, 1800);
      return;
    }

    const data = await api<{
      active: UpNextItem[];
      comingSoon?: UpNextItem[];
      completed: UpNextItem[];
      revision?: number;
      focusPending?: boolean;
    }>('/api/up-next');
    if (gen !== loadGenRef.current) return;
    if (typeof data.revision === 'number') lastRevisionRef.current = data.revision;
    setActive(data.active);
    setComingSoon(data.comingSoon || []);
    setCompleted(data.completed);
    setSelectedId((prev) => {
      const pool =
        currentFilter === 'done'
          ? data.completed
          : currentFilter === 'coming'
            ? data.comingSoon || []
            : data.active.filter((i) => i.type === currentFilter);
      if (prev && pool.some((i) => i.id === prev)) return prev;
      return pool[0]?.id || '';
    });
    setError('');

    // Warm queue after first paint/idle — never compete with hard-refresh taps.
    const coming = data.comingSoon || [];
    const poolNow =
      currentFilter === 'done'
        ? data.completed
        : currentFilter === 'coming'
          ? coming
          : data.active.filter((i) => i.type === currentFilter);
    afterPaintThenIdle(() => {
      prefetchUpNextDetails(
        [...poolNow, ...data.active, ...coming, ...data.completed],
        poolNow[0]?.id,
        'up-next'
      );
    }, 1800);

    // Focus labels fill in after the list paints (Jellyfin/TMDB enrichment).
    if (data.focusPending) {
      void (async () => {
        try {
          const focusData = await api<{
            revision: number;
            focuses: Record<string, UpNextFocus | null>;
          }>('/api/up-next/focus');
          if (gen !== loadGenRef.current) return;
          if (typeof focusData.revision === 'number') lastRevisionRef.current = focusData.revision;
          const map = focusData.focuses || {};
          setActive((prev) =>
            prev.map((item) => (item.id in map ? { ...item, focus: map[item.id] } : item))
          );
        } catch {
          /* list is usable without focus labels */
        }
      })();
    }
  };

  useUpNextLiveSync({
    onRevision: (revision) => {
      // First SSE snapshot seeds the cursor — do not double-fetch with mount load().
      if (!sseSeededRef.current) {
        sseSeededRef.current = true;
        lastRevisionRef.current = revision;
        return;
      }
      if (revision <= lastRevisionRef.current) return;
      lastRevisionRef.current = revision;
      // My List is a separate store — skip shared-queue SSE refreshes while viewing it.
      if (filterRef.current === 'mine') return;
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      syncTimerRef.current = setTimeout(() => {
        void load({ silent: true }).catch(() => undefined);
      }, 120);
    },
  });

  useMountAfterInteraction(() => {
    setListLoading(true);
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setListLoading(false));
    void api<ServicesConfig>('/api/health/config')
      .then((config) => {
        setCfg(config);
        if (config.modules?.androidTv !== false) {
          void api<AndroidTvDevicesResponse>('/api/android-tv/devices')
            .then(setAndroidTv)
            .catch(() => setAndroidTv(null));
        }
        if (config.modules?.roku !== false) {
          void api<RokuDevicesResponse>('/api/roku/devices')
            .then(setRoku)
            .catch(() => setRoku(null));
        }
      })
      .catch(() => undefined);
    return () => {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    };
  });

  const prevFilterRef = useRef(filter);
  useEffect(() => {
    if (prevFilterRef.current === filter) return;
    prevFilterRef.current = filter;
    setListLoading(true);
    void load()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setListLoading(false));
  }, [filter]);

  const listItems = useMemo(() => {
    if (filter === 'mine') return myList;
    if (filter === 'done') return completed;
    if (filter === 'coming') return comingSoon;
    return active.filter((i) => i.type === filter);
  }, [active, comingSoon, completed, filter, myList]);

  const { todayItems, queueItems } = useMemo(() => {
    if (filter !== 'tv' && filter !== 'movie') {
      return { todayItems: [] as UpNextItem[], queueItems: listItems };
    }
    const today = listItems.filter(
      (i) => i.airsToday || isIsoDateTodayPacific(i.nextDate ?? null)
    );
    const todayIds = new Set(today.map((i) => i.id));
    return {
      todayItems: today,
      queueItems: listItems.filter((i) => !todayIds.has(i.id)),
    };
  }, [filter, listItems]);

  type RailRow =
    | { kind: 'header'; key: string; label: string }
    | { kind: 'item'; key: string; item: UpNextItem };

  const railRows = useMemo((): RailRow[] => {
    if ((filter === 'tv' || filter === 'movie') && todayItems.length) {
      const rows: RailRow[] = [{ kind: 'header', key: 'hdr-today', label: 'Today' }];
      for (const item of todayItems) rows.push({ kind: 'item', key: item.id, item });
      if (queueItems.length) {
        rows.push({ kind: 'header', key: 'hdr-queue', label: 'Queue' });
        for (const item of queueItems) rows.push({ kind: 'item', key: item.id, item });
      }
      return rows;
    }
    return listItems.map((item) => ({ kind: 'item' as const, key: item.id, item }));
  }, [filter, todayItems, queueItems, listItems]);

  const detailSource = filter === 'mine' ? 'my-list' : 'up-next';
  const canReorderList = filter === 'tv' || filter === 'movie' || filter === 'mine';
  const showPriority = canReorderList || filter === 'done';
  const priorityEditable = canReorderList && !reorderMode;

  // Deep-link: /media/up-next/…/?select=<id>
  useEffect(() => {
    if (!selectFromQuery) return;
    const pool = [...active, ...comingSoon, ...completed, ...myList];
    const hit = pool.find((i) => i.id === selectFromQuery);
    if (!hit) return;
    const want: UpNextFilter = hit.type === 'movie' ? 'movie' : 'tv';
    if (filter === 'tv' || filter === 'movie') {
      if (filter !== want) {
        navigate(`${pathForUpNextFilter(want)}?select=${encodeURIComponent(selectFromQuery)}`, {
          replace: true,
        });
        return;
      }
    }
    setSelectedId(hit.id);
    navigate({ pathname: location.pathname, search: '', hash: location.hash }, { replace: true });
  }, [
    selectFromQuery,
    active,
    comingSoon,
    completed,
    myList,
    filter,
    navigate,
    location.pathname,
    location.hash,
  ]);

  useEffect(() => {
    if (!listItems.length) {
      setSelectedId('');
      return;
    }
    if (selectFromQuery) return;
    if (!listItems.some((i) => i.id === selectedId)) {
      setSelectedId(listItems[0].id);
    }
  }, [listItems, selectedId, selectFromQuery]);

  const selected = listItems.find((i) => i.id === selectedId) || null;
  const contentItem = listItems.find((i) => i.id === contentId) || null;
  const overviewSlotRef = useRef<HTMLDivElement | null>(null);
  const overviewRef = useRef<HTMLParagraphElement | null>(null);
  const overviewText = titleMeta?.overview?.trim() || contentItem?.overview?.trim() || '';

  useLayoutEffect(() => {
    // Drawer-closed mobile: skip clamp — detail pane isn't visible and RO work hitches taps.
    if (isMobile && !detailOpen) return;
    const slot = overviewSlotRef.current;
    const el = overviewRef.current;
    if (!slot || !el || detailLoading) return;

    const syncClamp = () => {
      const style = getComputedStyle(el);
      const parsedLh = parseFloat(style.lineHeight);
      const lineHeight =
        Number.isFinite(parsedLh) && parsedLh > 0
          ? parsedLh
          : (parseFloat(style.fontSize) || 13) * 1.35;
      const slotTop = slot.getBoundingClientRect().top;
      const actions = slot.parentElement?.querySelector('.upnext-actions');
      const actionsTop = actions?.getBoundingClientRect().top;
      const toActions =
        actionsTop != null && actionsTop > slotTop ? actionsTop - slotTop - 8 : 0;
      // Viewport floor covers the common case where the slot hasn't flexed yet and
      // actions sit immediately under a 1-line clamp (toActions ≈ 1lh).
      const toViewport = window.innerHeight - slotTop - 24;
      const budget = Math.max(
        slot.clientHeight,
        toActions >= lineHeight * 4 ? toActions : 0,
        isMobile ? Math.min(toViewport, lineHeight * 12) : 0
      );
      const minLines = isMobile ? 6 : 2;
      // Floor with a 1px epsilon so subpixel heights never leave a half-line.
      const lines = Math.max(minLines, Math.floor((budget - 1) / lineHeight));
      const maxHeight = lines * lineHeight;
      el.style.setProperty('-webkit-line-clamp', String(lines));
      el.style.setProperty('line-clamp', String(lines));
      el.style.maxHeight = `${maxHeight}px`;
    };

    const ro = new ResizeObserver(() => syncClamp());
    ro.observe(slot);
    syncClamp();
    // Second pass after drawer/flex settle (first paint often has budget ≈ 0).
    const raf = requestAnimationFrame(() => syncClamp());
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [contentItem?.id, overviewText, detailOpen, detailLoading, posterTheme, isMobile]);

  const contentItemRef = useRef(contentItem);
  contentItemRef.current = contentItem;
  const paintUi = !isMobile || detailOpen;

  // Content load gated on contentId. Mobile drawer closed = cache-only; kiosk paints with Loader mask.
  useGatedDetailLoad<UpNextDetailBundle>({
    contentId,
    paintUi,
    getCached: (id) => detailCache.get(`${detailSource}:${id}`),
    fetchBundle: async (id) => {
      const item = contentItemRef.current;
      if (!item || item.id !== id) {
        const fallback = listItems.find((i) => i.id === id);
        if (!fallback) throw new Error('Missing up-next item');
        return fetchUpNextDetail(fallback, detailSource);
      }
      return fetchUpNextDetail(item, detailSource);
    },
    commitUi: (bundle) => {
      setProviders(bundle.providers);
      setLibrary(bundle.library);
      setTitleMeta(bundle.meta);
      setMsg('');
    },
    clearUi: () => {
      setProviders(null);
      setTitleMeta(null);
      setLibrary(null);
      setDetailLoading(false);
    },
    onSettle: () => setDetailSettleGen((g) => g + 1),
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
    setLoading: setDetailLoading,
  });

  // Freeze background prefetch for the whole selection → content gate window.
  useInteractionPause(Boolean(selectedId && selectedId !== contentId));

  // After hard refresh, don't compete with the first taps — warm the queue once idle.
  useEffect(() => {
    if (!listItems.length) return;
    return afterPaintThenIdle(() => {
      prefetchUpNextDetails(listItems, selectedId || listItems[0]?.id, detailSource);
    }, 1800);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-queue when list identity changes
  }, [listItems, detailSource]);

  // Neighbors only after content gate opens (never during selection transition).
  useEffect(() => {
    if (!contentId || !listItems.length) return;
    if (contentId !== selectedId) return;
    return afterPaintThenIdle(() => {
      prefetchUpNextNeighbors(listItems, contentId, detailSource);
    }, 400);
  }, [contentId, selectedId, listItems, detailSource]);

  // Step 5: poster → shell theme after content+fab settle (list + detail).
  useLatePosterShellTheme({
    settleGen: detailSettleGen,
    itemId: contentItem?.id,
    ensureTheme: () =>
      contentItem ? ensureUpNextTheme(contentItem, detailSource) : Promise.resolve(null),
    setPosterTheme,
    setContentTheme,
  });

  const stageStyle = useMemo(
    () => (posterTheme ? (themeToStageCssVars(posterTheme) as CSSProperties) : undefined),
    [posterTheme]
  );

  // Kiosk/split-pane: mask selection gate + fetch; keep prior detail under the overlay.
  const showStageDetail = Boolean(contentItem) && !(!isMobile && listLoading);

  const preferredName = cfg?.jellyfin?.preferredDeviceName || 'Rivendell';
  const preferredTvId = cfg?.preferredTv || roku?.preferredTv || androidTv?.preferredTv || null;
  const rokuDevice = resolveRokuDevice(roku?.devices, preferredTvId, tvSessionId);
  const androidDevice = resolveAndroidTvDevice(
    androidTv?.devices,
    preferredTvId,
    tvSessionId
  );
  const tvKind: 'roku' | 'android_tv' | null = (() => {
    if (tvSessionId) {
      if (rokuDevice && rokuDevice.id === tvSessionId) return 'roku';
      if (androidDevice && androidDevice.id === tvSessionId) return 'android_tv';
    }
    if (preferredTvId && rokuDevice && rokuDevice.id === preferredTvId) return 'roku';
    if (preferredTvId && androidDevice && androidDevice.id === preferredTvId) {
      return 'android_tv';
    }
    if (rokuDevice) return 'roku';
    if (androidDevice) return 'android_tv';
    return null;
  })();
  const tvDevice =
    tvKind === 'roku' ? rokuDevice : tvKind === 'android_tv' ? androidDevice : null;
  const tvChoices = [
    ...(roku?.devices || [])
      .filter((d) => d.enabled !== false)
      .map((d) => ({ id: d.id, name: d.name, kind: 'roku' as const })),
    ...(androidTv?.devices || [])
      .filter((d) => d.enabled !== false)
      .map((d) => ({ id: d.id, name: `${d.name} (Android TV)`, kind: 'android_tv' as const })),
  ];
  const pickTv = (id: string) => {
    const choice = tvChoices.find((d) => d.id === id);
    if (choice?.kind === 'roku') {
      writeRokuSessionDevice(id);
      writeAndroidTvSessionDevice(null);
    } else {
      writeAndroidTvSessionDevice(id);
      writeRokuSessionDevice(null);
    }
    setTvSessionId(id);
  };
  const tvEnabled = Boolean(
    tvDevice &&
      ((tvKind === 'roku' && roku?.enabled !== false) ||
        (tvKind === 'android_tv' && androidTv?.enabled))
  );
  const tvLaunchBusy = androidLaunch.busy || rokuLaunch.busy;
  const tvLaunchStatus = rokuLaunch.status || androidLaunch.status;
  const tvLaunchError = rokuLaunch.error || androidLaunch.error;

  useEffect(() => {
    if (!tvLaunchBusy || !tvLaunchStatus) return;
    setLaunchModal((prev) =>
      prev?.phase === 'busy' ? { phase: 'busy', text: tvLaunchStatus } : prev
    );
  }, [tvLaunchBusy, tvLaunchStatus]);

  const launchOnActiveTv = async (input: {
    mediaId: string;
    mediaType: 'movie' | 'tv' | 'episode';
    provider: string;
    title?: string;
    tmdbId?: number | null;
    jellyfinId?: string | null;
    seasonNumber?: number;
    episodeNumber?: number;
  }) => {
    if (!tvDevice || !tvKind) return null;
    if (tvKind === 'roku') {
      const r = await rokuLaunch.launch({
        ...input,
        deviceId: tvDevice.id,
        deviceName: tvDevice.name,
      });
      return r;
    }
    return androidLaunch.launch({
      ...input,
      deviceId: tvDevice.id,
      deviceName: tvDevice.name,
    });
  };

  const messageForTvLaunch = (r: NonNullable<Awaited<ReturnType<typeof launchOnActiveTv>>>) =>
    tvKind === 'roku' ? messageForRokuLaunchResult(r) : messageForLaunchResult(r);

  const sendTvRemote = async (action: string) => {
    if (!tvDevice || !tvKind) return;
    if (tvKind === 'roku') await rokuLaunch.sendRemote(tvDevice.id, action);
    else await androidLaunch.sendRemote(tvDevice.id, action);
  };

  // TMDB watch/providers flatrate (+ rent not already covered). Collapse Premium/Essential/
  // Amazon-channel clones into one chip per launch brand (e.g. one Paramount+).
  const providerList = (() => {
    const raw = [
      ...(providers?.flatrate || []),
      ...((providers?.rent || []).filter((p) => !(providers?.flatrate || []).some((f) => f.id === p.id))),
    ];
    const seenBrand = new Set<string>();
    const out: typeof raw = [];
    for (const p of raw) {
      const brand = providerKeyFromName(p.name) || `id:${p.id}`;
      if (seenBrand.has(brand)) continue;
      seenBrand.add(brand);
      // Prefer a clean display name for known brands.
      if (brand === 'paramount_plus') out.push({ ...p, name: 'Paramount+' });
      else if (brand === 'apple_tv') out.push({ ...p, name: 'Apple TV' });
      else if (brand === 'peacock') out.push({ ...p, name: 'Peacock' });
      else if (brand === 'disney_plus') out.push({ ...p, name: 'Disney+' });
      else if (brand === 'prime_video') out.push({ ...p, name: 'Prime Video' });
      else out.push(p);
    }
    return out;
  })();

  const launchableProviders = providerList.filter((p) => providerKeyFromName(p.name));

  const playOnJellyfin = async (jellyfinId?: string | null) => {
    const itemId = jellyfinId || library?.jellyfinId;
    if (!itemId) return;
    setBusy(true);
    setMsg('');
    try {
      const sessions = await api<Session[]>('/api/jellyfin/sessions');
      const list = Array.isArray(sessions) ? sessions : [];
      const room =
        pickJellyfinRoomSession(
          list.map((s) => ({
            Id: s.Id,
            DeviceName: s.DeviceName,
            NowPlayingItem: s.NowPlayingItem,
          })),
          preferredName,
          { allowAnyFallback: true }
        ) ||
        list.find((s) => s.DeviceName === preferredName) ||
        list[0];
      if (!room) {
        setMsg(`No “${preferredName}” session online`);
        return;
      }
      await api(`/api/jellyfin/sessions/${encodeURIComponent(room.Id)}/playing`, {
        method: 'POST',
        body: JSON.stringify({ itemIds: [itemId] }),
      });
      setMsg(`Playing on ${room.DeviceName || preferredName}`);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const launchOnTv = async (
    providerName: string,
    opts?: { seasonNumber?: number; episodeNumber?: number }
  ) => {
    if (!selected || !tvDevice) {
      setMsg('No TV is configured');
      return;
    }
    const provider = providerKeyFromName(providerName);
    if (!provider) {
      setMsg('This provider cannot be launched on the TV yet.');
      return;
    }
    setBusy(true);
    setLaunchModal({ phase: 'busy', text: `Connecting to ${tvDevice.name}…` });
    try {
      const r = await launchOnActiveTv({
        mediaId: selected.id,
        mediaType: selected.type === 'tv' ? 'tv' : 'movie',
        provider,
        title: selected.title,
        tmdbId: selected.tmdbId,
        jellyfinId: provider === 'jellyfin' ? library?.jellyfinId : null,
        seasonNumber: opts?.seasonNumber,
        episodeNumber: opts?.episodeNumber,
      });
      if (r?.success) {
        setLaunchModal(null);
        setSheetOpen(true);
      } else {
        setLaunchModal({
          phase: 'error',
          text: r ? messageForTvLaunch(r) : tvLaunchError || 'Launch failed.',
        });
      }
    } catch (err) {
      setLaunchModal({
        phase: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const playFocus = async () => {
    if (!selected) return;
    const focus = selected.focus;
    if (focus?.jellyfinId) {
      await playOnJellyfin(focus.jellyfinId);
      return;
    }
    if (library?.jellyfinId && selected.type === 'movie') {
      await playOnJellyfin(library.jellyfinId);
      return;
    }
    const seasonNumber = focus?.seasonNumber;
    const episodeNumber = focus?.episodeNumber;
    const firstProvider = launchableProviders[0];
    if (firstProvider && tvEnabled) {
      await launchOnTv(firstProvider.name, { seasonNumber, episodeNumber });
      return;
    }
    if (library?.inLibrary) {
      await playOnJellyfin(library.jellyfinId);
      return;
    }
    setMsg(
      selected.type === 'tv'
        ? 'Choose an episode or streaming app to play.'
        : 'No playable service available for this title.'
    );
    if (selected.type === 'tv') setEpisodePickerOpen(true);
  };

  const launchJellyfinAppOnTv = async () => {
    if (!selected || !tvDevice) return;
    setBusy(true);
    setLaunchModal({ phase: 'busy', text: `Connecting to ${tvDevice.name}…` });
    try {
      const r = await launchOnActiveTv({
        mediaId: selected.id,
        mediaType: selected.type === 'tv' ? 'tv' : 'movie',
        provider: 'jellyfin',
        title: selected.title,
        tmdbId: selected.tmdbId,
        jellyfinId: library?.jellyfinId,
      });
      if (r?.success) {
        setLaunchModal(null);
        setSheetOpen(true);
      } else {
        setLaunchModal({
          phase: 'error',
          text: r ? messageForTvLaunch(r) : tvLaunchError || 'Launch failed.',
        });
      }
    } catch (err) {
      setLaunchModal({
        phase: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const search = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setError('');
    try {
      const data = await api<{ results: SearchHit[] }>(
        `/api/up-next/search?q=${encodeURIComponent(query.trim())}`
      );
      setHits(data.results || []);
      setSearchOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addHit = async (hit: SearchHit) => {
    if (filter === 'mine') {
      await api('/api/my-list', {
        method: 'POST',
        body: JSON.stringify(hit),
      });
      setSearchOpen(false);
      setQuery('');
      setHits([]);
      await load();
      return;
    }
    await api('/api/up-next', {
      method: 'POST',
      body: JSON.stringify(hit),
    });
    setSearchOpen(false);
    setQuery('');
    setHits([]);
    setFilter(hit.type === 'movie' ? 'movie' : 'tv');
    await load();
  };

  const toggleWatched = async (id: string, watched: boolean) => {
    await api(`/api/up-next/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ watched }),
    });
    if (isMobile) setDetailOpen(false);
    await load();
  };

  const moveToQueue = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/up-next/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ forceQueue: true, forceComingSoon: false }),
      });
      setFilter(selected?.type === 'movie' ? 'movie' : 'tv');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const moveToComingSoon = async (id: string) => {
    setBusy(true);
    try {
      await api(`/api/up-next/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ forceComingSoon: true, forceQueue: false }),
      });
      setFilter('coming');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const saveProgress = async (
    id: string,
    progress: { seasonNumber: number; episodeNumber: number } | null,
    playAfter = false,
    providerName?: string
  ) => {
    setBusy(true);
    try {
      await api(`/api/up-next/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ progress }),
      });
      setEpisodePickerOpen(false);
      await load();
      if (playAfter && progress) {
        // load() refreshes selected.focus; play via jellyfin resolve on next tick using progress
        const refreshed = await api<{
          active: UpNextItem[];
          comingSoon?: UpNextItem[];
          completed: UpNextItem[];
        }>('/api/up-next');
        const pool = [
          ...(refreshed.active || []),
          ...(refreshed.comingSoon || []),
          ...(refreshed.completed || []),
        ];
        const item = pool.find((i) => i.id === id);
        if (item?.focus?.jellyfinId) {
          await playOnJellyfin(item.focus.jellyfinId);
        } else if (providerName && tvEnabled) {
          await launchOnTv(providerName, {
            seasonNumber: progress.seasonNumber,
            episodeNumber: progress.episodeNumber,
          });
        } else if (launchableProviders[0] && tvEnabled) {
          await launchOnTv(launchableProviders[0].name, {
            seasonNumber: progress.seasonNumber,
            episodeNumber: progress.episodeNumber,
          });
        } else {
          setMsg(`Up next set to S${progress.seasonNumber}E${progress.episodeNumber}`);
        }
      }
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const promoteFromMyList = async (id: string) => {
    setBusy(true);
    try {
      const result = await api<{
        upNextId: string;
        upNext: UpNextItem;
      }>(`/api/my-list/${encodeURIComponent(id)}/promote`, { method: 'POST' });
      if (isMobile) setDetailOpen(false);
      setFilter(result.upNext?.type === 'movie' ? 'movie' : 'tv');
      await load();
      if (result.upNextId) setSelectedId(result.upNextId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (filter === 'mine') {
      await api(`/api/my-list/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } else {
      await api(`/api/up-next/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }
    if (isMobile) setDetailOpen(false);
    await load();
  };

  const persistOrder = async (ordered: UpNextItem[]) => {
    if (filter === 'mine') {
      setMyList(ordered.map((item, idx) => ({ ...item, priority: idx + 1 })));
      try {
        await api('/api/my-list/reorder', {
          method: 'PUT',
          body: JSON.stringify({ ids: ordered.map((i) => i.id) }),
        });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        await load();
      }
      return;
    }
    if (filter !== 'tv' && filter !== 'movie') return;
    const type = filter;
    // Merge reordered type back into active for local UI, then persist type-scoped order.
    setActive((prev) => {
      const others = prev.filter((i) => i.type !== type);
      const nextType = ordered.filter((i) => i.type === type).map((item, idx) => ({
        ...item,
        priority: idx + 1,
      }));
      return [...nextType, ...others];
    });
    try {
      await api('/api/up-next/reorder', {
        method: 'PUT',
        body: JSON.stringify({
          type,
          ids: ordered.filter((i) => i.type === type).map((i) => i.id),
        }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    }
  };

  const reorderByIds = (fromId: string, overId: string) => {
    if (!reorderMode || fromId === overId || !canReorderList) return;
    if (filter === 'mine') {
      setMyList((prev) => {
        const from = prev.findIndex((i) => i.id === fromId);
        const to = prev.findIndex((i) => i.id === overId);
        if (from < 0 || to < 0) return prev;
        const next = [...prev];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next.map((item, idx) => ({ ...item, priority: idx + 1 }));
      });
      return;
    }
    setActive((prev) => {
      const typed = prev.filter((i) => i.type === filter);
      const others = prev.filter((i) => i.type !== filter);
      const from = typed.findIndex((i) => i.id === fromId);
      const to = typed.findIndex((i) => i.id === overId);
      if (from < 0 || to < 0) return prev;
      const next = [...typed];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      const renumbered = next.map((item, idx) => ({ ...item, priority: idx + 1 }));
      return [...renumbered, ...others];
    });
  };

  const finishDrag = () => {
    if (!dragId.current || !reorderMode || !canReorderList) {
      dragId.current = null;
      setDraggingId(null);
      return;
    }
    dragId.current = null;
    setDraggingId(null);
    if (filter === 'mine') {
      setMyList((prev) => {
        void persistOrder(prev);
        return prev;
      });
      return;
    }
    setActive((prev) => {
      const typed = prev.filter((i) => i.type === filter);
      void persistOrder(typed);
      return prev;
    });
  };

  const setItemPriority = async (id: string, raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 1) {
      await load();
      return;
    }
    setBusy(true);
    try {
      if (filter === 'mine') {
        await api(`/api/my-list/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ priority: Math.floor(n) }),
        });
      } else {
        await api(`/api/up-next/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ priority: Math.floor(n) }),
        });
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await load();
    } finally {
      setBusy(false);
    }
  };

  const launchBusy = busy || tvLaunchBusy;

  return (
    <div className="corkboard corkboard--split">
      {error ? <p className="error">{error}</p> : null}
      {msg ? <p className="muted">{msg}</p> : null}
      {launchModal ? (
        <div
          className="modal-backdrop modal-backdrop--launch"
          role="presentation"
          onClick={launchModal.phase === 'error' ? () => setLaunchModal(null) : undefined}
        >
          <div
            className="modal modal--launch"
            role="dialog"
            aria-busy={launchModal.phase === 'busy'}
            aria-label="Launching on TV"
            onClick={(e) => e.stopPropagation()}
          >
            {launchModal.phase === 'busy' ? (
              <Loader label={launchModal.text} />
            ) : (
              <>
                <p className="error">{launchModal.text}</p>
                <Button onClick={() => setLaunchModal(null)}>Close</Button>
              </>
            )}
          </div>
        </div>
      ) : null}
      <div className="chrome-toolbar upnext-toolbar">
        <div className="chrome-toolbar__tabs upnext-toolbar__tabs row">
          <Button size="small" variant={filter === 'tv' ? 'gold' : 'default'} onClick={() => setFilter('tv')}>TV</Button>
          <Button size="small" variant={filter === 'movie' ? 'gold' : 'default'} onClick={() => setFilter('movie')}>Movies</Button>
          <Button size="small" variant={filter === 'mine' ? 'gold' : 'default'} onClick={() => setFilter('mine')}>
            My List{myList.length ? ` (${myList.length})` : ''}
          </Button>
          <Button size="small" variant={filter === 'coming' ? 'gold' : 'default'} onClick={() => setFilter('coming')}>
            Coming Soon{comingSoon.length ? ` (${comingSoon.length})` : ''}
          </Button>
          <Button size="small" variant={filter === 'done' ? 'gold' : 'default'} onClick={() => setFilter('done')}>Done</Button>
        </div>
        <div className="chrome-toolbar__trailing upnext-toolbar__search row">
          <input
            className="cork-input cork-input--compact"
            value={query}
            placeholder="Search TMDB + TVDB…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') search(); }}
          />
          <Button size="small" variant="gold" disabled={busy} onClick={search}>{busy ? '…' : 'Add'}</Button>
        </div>
      </div>

      <div className={`upnext-layout${isMobile ? ' upnext-layout--drawer' : ''}${reorderMode ? ' upnext-layout--reorder' : ''}`}>
        <aside className="upnext-rail">
          <ScrollJumpPane className="scroll-jump--fill upnext-rail__pane">
            <div className="upnext-rail__list">
            {isMobile && listLoading ? (
              <Loader label="Loading queue…" />
            ) : (
              <>
                {railRows.map((row) => {
                  if (row.kind === 'header') {
                    return (
                      <div key={row.key} className="upnext-rail__section">
                        {row.label}
                      </div>
                    );
                  }
                  const item = row.item;
                  return (
                  <div
                    key={item.id}
                    className={[
                      'upnext-rail__item',
                      selectedId === item.id && !reorderMode ? 'upnext-rail__item--active' : '',
                      draggingId === item.id ? 'upnext-rail__item--dragging' : '',
                      reorderMode ? 'upnext-rail__item--reorder' : '',
                    ].filter(Boolean).join(' ')}
                    data-upnext-id={item.id}
                  >
                    {reorderMode && canReorderList ? (
                      <button
                        type="button"
                        className="upnext-rail__main upnext-rail__main--drag"
                        onPointerDown={(e) => {
                          movedRef.current = false;
                          dragId.current = item.id;
                          setDraggingId(item.id);
                          (e.currentTarget as HTMLButtonElement).setPointerCapture(e.pointerId);
                        }}
                        onPointerMove={(e) => {
                          if (!dragId.current || e.buttons === 0) return;
                          movedRef.current = true;
                          const el = document.elementFromPoint(e.clientX, e.clientY);
                          const row = el?.closest('[data-upnext-id]') as HTMLElement | null;
                          const overId = row?.dataset.upnextId;
                          if (overId) reorderByIds(dragId.current, overId);
                        }}
                        onPointerUp={() => {
                          if (movedRef.current) finishDrag();
                          else {
                            dragId.current = null;
                            setDraggingId(null);
                          }
                        }}
                        onPointerCancel={() => {
                          dragId.current = null;
                          setDraggingId(null);
                          movedRef.current = false;
                        }}
                      >
                        <span className="upnext-rail__num upnext-rail__num--static">{item.priority}</span>
                        <span className="upnext-rail__text">
                          <span className="upnext-rail__title">{item.title}</span>
                          {item.focus?.label ? (
                            <span className="upnext-rail__focus">{item.focus.label}</span>
                          ) : null}
                        </span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="upnext-rail__main"
                        onClick={() => {
                          setSelectedId(item.id);
                        }}
                      >
                        {showPriority ? (
                          priorityEditable ? (
                          <input
                            className="upnext-rail__priority"
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            aria-label={`Priority for ${item.title}`}
                            defaultValue={item.priority}
                            key={`${item.id}-${item.priority}`}
                            onClick={(e) => e.stopPropagation()}
                            onPointerDown={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void setItemPriority(item.id, (e.target as HTMLInputElement).value);
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                            onBlur={(e) => {
                              if (String(item.priority) !== e.target.value.trim()) {
                                void setItemPriority(item.id, e.target.value);
                              }
                            }}
                          />
                          ) : (
                            <span className="upnext-rail__num">{item.priority}</span>
                          )
                        ) : (
                          <span className="upnext-rail__num upnext-rail__num--date" aria-hidden>
                            ·
                          </span>
                        )}
                        <span className="upnext-rail__text">
                          <span className="upnext-rail__title">{item.title}</span>
                          {filter === 'coming' && item.nextDate ? (
                            <span className="upnext-rail__focus">
                              {item.datePrecision === 'year' || item.yearOnly
                                ? String(item.yearOnly || item.nextDate.slice(0, 4))
                                : item.nextDate}
                            </span>
                          ) : item.focus?.label ? (
                            <span className="upnext-rail__focus">{item.focus.label}</span>
                          ) : null}
                        </span>
                      </button>
                    )}
                    {!reorderMode ? (
                      <button
                        type="button"
                        className="upnext-rail__remove"
                        aria-label={`Remove ${item.title}`}
                        title="Remove"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          void remove(item.id);
                        }}
                      >
                        ×
                      </button>
                    ) : (
                      <span className="upnext-rail__drag-hint" aria-hidden>
                        ⇅
                      </span>
                    )}
                  </div>
                  );
                })}
                {!listItems.length ? (
                  <p className="muted">
                    {filter === 'mine'
                      ? 'Your personal list is empty. Search to add titles — only you see this.'
                      : 'Nothing here yet.'}
                  </p>
                ) : null}
                {reorderMode ? (
                  <p className="upnext-rail__hint">Drag items to set order</p>
                ) : filter === 'coming' ? (
                  <p className="upnext-rail__hint">Sorted by release date</p>
                ) : filter === 'mine' ? (
                  <p className="upnext-rail__hint">Private to you · Move to Up Next when ready</p>
                ) : canReorderList ? (
                  <p className="upnext-rail__hint">Edit # or tap Reorder to drag</p>
                ) : null}
              </>
            )}
            </div>
          </ScrollJumpPane>
          {canReorderList ? (
            <div className="upnext-rail__footer">
              <Button
                size="small"
                variant={reorderMode ? 'gold' : 'default'}
                className="upnext-rail__reorder"
                onClick={() => setReorderMode((v) => !v)}
              >
                {reorderMode ? 'Done' : 'Reorder'}
              </Button>
            </div>
          ) : null}
        </aside>

        {isMobile ? (
          <button
            type="button"
            className={[
              'detail-fab',
              'upnext-detail-fab',
              detailOpen ? 'detail-fab--open upnext-detail-fab--open' : 'upnext-detail-fab--docked',
              detailFabDock.phaseClass,
            ]
              .filter(Boolean)
              .join(' ')}
            style={detailOpen ? undefined : detailFabDock.style}
            aria-label={detailOpen ? 'Close title details' : 'Open title details'}
            aria-expanded={detailOpen}
            disabled={!listItems.length}
            onClick={() => setDetailOpen((v) => !v)}
          >
            <span className="detail-fab__chevron upnext-detail-fab__chevron" aria-hidden />
          </button>
        ) : null}

        <div
          className={[
            'upnext-stage-wrap',
            isMobile ? 'upnext-stage-wrap--drawer' : '',
            isMobile && detailOpen ? 'upnext-stage-wrap--open' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-hidden={isMobile && !detailOpen}
        >
          {!listLoading && !detailLoading && contentItem && showPriority && !reorderMode && (!isMobile || detailOpen) ? (
            <div className="upnext-rank-badge" aria-label={`Priority ${contentItem.priority}`}>
              {contentItem.priority}
            </div>
          ) : null}
          <div
            className={`upnext-stage${posterTheme ? ' upnext-stage--themed' : ''}`}
            style={stageStyle}
          >
          <ScrollJumpPane className="scroll-jump--fill">
          {showStageLoader ? (
            <Loader
              overlay
              label={listLoading && !isMobile ? 'Loading queue…' : 'Loading title…'}
            />
          ) : null}
          {showStageDetail && contentItem ? (
            <Reveal key={contentItem.id} className="upnext-detail">
                {contentItem.posterUrl ? (
                  <ResponsiveImg
                    className="upnext-detail__poster"
                    src={proxyMediaUrl(contentItem.posterUrl) || contentItem.posterUrl}
                    preset="posterDetail"
                    alt=""
                    loading="eager"
                  />
                ) : (
                  <div className="upnext-detail__poster upnext-detail__poster--ph" />
                )}
                <div className="upnext-detail__body">
                  {titleMeta?.logoUrl ? (
                    <h3 className="upnext-detail__title upnext-detail__title--logo">
                      <ResponsiveImg
                        className="upnext-detail__title-logo"
                        src={proxyMediaUrl(titleMeta.logoUrl) || titleMeta.logoUrl}
                        preset="logo"
                        alt={contentItem.title}
                        loading="eager"
                      />
                    </h3>
                  ) : (
                    <h3 className="upnext-detail__title">
                      {contentItem.title}
                      {contentItem.year ? ` (${contentItem.year})` : ''}
                    </h3>
                  )}
                  <div className="muted">
                    {contentItem.type === 'tv' ? 'TV series' : 'Movie'}
                    {titleMeta?.logoUrl && contentItem.year ? ` · ${contentItem.year}` : ''}
                    {contentItem.type === 'tv' && titleMeta?.nextAir?.label
                      ? ` · ${titleMeta.nextAir.label}`
                      : contentItem.type === 'movie' && titleMeta?.streaming?.label
                        ? ` · ${titleMeta.streaming.label}`
                        : contentItem.nextDate
                          ? ` · ${
                              contentItem.nextDateKind === 'theatrical'
                                ? 'Theatrical'
                                : contentItem.nextDateKind === 'streaming'
                                  ? 'Streaming'
                                  : contentItem.nextDateKind === 'season'
                                    ? 'Season'
                                    : 'Next'
                            } · ${
                              contentItem.datePrecision === 'year' || contentItem.yearOnly
                                ? String(contentItem.yearOnly || contentItem.nextDate.slice(0, 4))
                                : contentItem.nextDate
                            }`
                          : ''}
                  </div>
                  {contentItem.focus ? (
                    <div className="upnext-focus">
                      Up next · {contentItem.focus.label}
                      {contentItem.focus.progressPercent != null
                        ? ` · ${contentItem.focus.progressPercent}%`
                        : ''}
                    </div>
                  ) : null}
                  {titleMeta?.genres?.length ? (
                    <div className="upnext-detail__genres">{titleMeta.genres.join(' · ')}</div>
                  ) : null}

                  {tvEnabled || providerList.length ? (
                    <div className="upnext-watch" role="group" aria-label="Watch on TV">
                      {tvEnabled ? (
                        <div className="upnext-play-on">
                          <label className="upnext-play-on__label" htmlFor="upnext-tv-select">
                            Play on
                          </label>
                          {tvChoices.length > 1 ? (
                            <CorkSelect
                              id="upnext-tv-select"
                              value={tvDevice?.id || ''}
                              onChange={(id) => pickTv(id)}
                              options={tvChoices.map((d) => ({ value: d.id, label: d.name }))}
                            />
                          ) : (
                            <span className="upnext-watch__device" id="upnext-tv-select">
                              {tvDevice?.name || 'TV'}
                            </span>
                          )}
                        </div>
                      ) : null}
                      {providerList.length ? (
                        <div className="provider-row" aria-label="Streaming services">
                          {providerList.map((p) => {
                            const launchKey = providerKeyFromName(p.name);
                            const canLaunch = Boolean(launchKey && tvEnabled);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`provider-chip${!canLaunch ? ' provider-chip--disabled' : ''}`}
                                disabled={launchBusy || !canLaunch}
                                title={
                                  canLaunch
                                    ? `Open ${p.name} on ${tvDevice?.name || 'TV'}`
                                    : `${p.name} (available — launch not wired yet)`
                                }
                                aria-label={
                                  canLaunch
                                    ? `Open ${p.name} on ${tvDevice?.name || 'TV'}`
                                    : `${p.name} available`
                                }
                                onClick={() => {
                                  if (!canLaunch) return;
                                  void launchOnTv(p.name, {
                                    seasonNumber: contentItem.focus?.seasonNumber,
                                    episodeNumber: contentItem.focus?.episodeNumber,
                                  });
                                }}
                              >
                                <ProviderIcon
                                  id={p.id}
                                  name={p.name}
                                  logoUrl={p.logoUrl}
                                  size={28}
                                />
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="upnext-actions">
                    {filter !== 'done' && filter !== 'coming' ? (
                      <Button
                        size="small"
                        variant="gold"
                        disabled={launchBusy}
                        onClick={() => void playFocus()}
                      >
                        {contentItem.focus
                          ? `Play ${contentItem.focus.kind === 'episode' ? contentItem.focus.label.split(' · ')[0] : 'focus'}`
                          : library?.inLibrary
                            ? `Play on ${preferredName}`
                            : tvEnabled
                              ? 'Play on TV'
                              : 'Play'}
                      </Button>
                    ) : null}
                    {contentItem.type === 'tv' && filter !== 'done' && filter !== 'mine' ? (
                      <Button size="small" disabled={busy} onClick={() => setEpisodePickerOpen(true)}>
                        {contentItem.focus
                          ? isKiosk
                            ? 'Episodes'
                            : 'Browse episodes'
                          : isKiosk
                            ? 'Episode'
                            : 'Choose episode'}
                      </Button>
                    ) : null}
                    {cfg?.modules?.jellyfin !== false && library?.inLibrary && !(contentItem.focus?.jellyfinId) ? (
                      <Button size="small" disabled={launchBusy} onClick={() => void playOnJellyfin()}>
                        {isKiosk ? 'Library' : `Play library on ${preferredName}`}
                      </Button>
                    ) : null}
                    {cfg?.modules?.jellyfin !== false && tvEnabled && library?.inLibrary ? (
                      <Button size="small" disabled={launchBusy} onClick={launchJellyfinAppOnTv}>
                        {isKiosk ? 'Jellyfin' : 'Jellyfin app on TV'}
                      </Button>
                    ) : null}
                    {tvEnabled && remoteOpen ? (
                      <Button size="small" onClick={() => setRemoteOpen(false)}>Hide remote</Button>
                    ) : null}
                    {filter === 'done' ? (
                      <Button size="small" onClick={() => toggleWatched(contentItem.id, false)}>
                        Restore
                      </Button>
                    ) : filter === 'coming' ? (
                      <Button
                        size="small"
                        variant="gold"
                        disabled={busy}
                        onClick={() => moveToQueue(contentItem.id)}
                      >
                        {isKiosk ? 'Up Next' : 'Move to Up Next'}
                      </Button>
                    ) : filter === 'mine' ? (
                      <Button
                        size="small"
                        variant="gold"
                        disabled={busy}
                        onClick={() => void promoteFromMyList(contentItem.id)}
                      >
                        {isKiosk ? 'Up Next' : 'Move to Up Next'}
                      </Button>
                    ) : (
                      <>
                        <Button size="small" variant="gold" onClick={() => toggleWatched(contentItem.id, true)}>
                          Watched
                        </Button>
                        <Button size="small" disabled={busy} onClick={() => moveToComingSoon(contentItem.id)}>
                          {isKiosk ? 'Coming Soon' : 'Move to Coming Soon'}
                        </Button>
                      </>
                    )}
                    <Button size="small" variant="danger" onClick={() => remove(contentItem.id)}>
                      Remove
                    </Button>
                  </div>

                  <div ref={overviewSlotRef} className="upnext-detail__overview-slot">
                    <p ref={overviewRef} className="upnext-detail__overview">
                      {overviewText || 'No synopsis.'}
                    </p>
                  </div>

                  {tvEnabled && remoteOpen && tvDevice ? (
                    <div className="tv-remote" role="group" aria-label="TV remote">
                      <div className="tv-remote__dpad">
                        <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('up')}>▲</button>
                        <div className="tv-remote__mid">
                          <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('left')}>◀</button>
                          <button type="button" className="tv-remote__btn tv-remote__btn--ok" disabled={launchBusy} onClick={() => void sendTvRemote('select')}>OK</button>
                          <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('right')}>▶</button>
                        </div>
                        <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('down')}>▼</button>
                      </div>
                      <div className="tv-remote__row">
                        <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('back')}>Back</button>
                        <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('home')}>Home</button>
                        <button type="button" className="tv-remote__btn" disabled={launchBusy} onClick={() => void sendTvRemote('playPause')}>⏯</button>
                      </div>
                    </div>
                  ) : null}
                </div>
            </Reveal>
          ) : !showStageLoader ? (
            <p className="muted">Select a title from the list.</p>
          ) : null}
          </ScrollJumpPane>
          </div>
        </div>
      </div>

      {searchOpen ? (
        <TitleSearchModal
          title="Pick a title"
          hits={hits.map((hit) => ({
            key: `${hit.source}-${hit.type}-${hit.tmdbId || 'x'}-${hit.tvdbId || 'x'}-${hit.title}`,
            title: hit.title,
            year: hit.year,
            overview: hit.overview,
            posterUrl: hit.posterUrl,
            type: hit.type,
            source: hit.source,
            nextAir: hit.nextAir,
            streaming: hit.streaming,
          }))}
          busy={busy}
          onClose={() => setSearchOpen(false)}
          onPick={(key) => {
            const hit = hits.find(
              (h) => `${h.source}-${h.type}-${h.tmdbId || 'x'}-${h.tvdbId || 'x'}-${h.title}` === key
            );
            if (hit) void addHit(hit);
          }}
        />
      ) : null}

      {episodePickerOpen && selected?.type === 'tv' ? (
        <EpisodePickerModal
          item={selected}
          library={library}
          providers={providerList}
          busy={busy || launchBusy}
          onClose={() => setEpisodePickerOpen(false)}
          onSelect={(progress, playAfter, providerName) => {
            void saveProgress(selected.id, progress, playAfter, providerName);
          }}
        />
      ) : null}
    </div>
  );
}
