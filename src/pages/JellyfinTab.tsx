import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import Loader from '../components/Loader';
import ScrollJumpPane from '../components/ScrollJumpPane';
import ResponsiveImg from '../components/ResponsiveImg';
import { withAppBase } from '../lib/appBase';
import { appPath } from '../lib/trailingSlash';
import { api } from '../lib/api';
import type { ServicesConfig } from '../lib/types';
import {
  isInteractionPaused,
  useInteractionPause,
  useMountAfterInteraction,
  usePageEnterGate,
  yieldToMain,
} from '../lib/interactionPriority';
import { useSelectionContentGate } from '../lib/useSelectionContentGate';
import { useRegisterPagePager } from '../lib/pagePager';
import {
  jellyfinSectionFromPath,
  pathForJellyfinSection,
  type JellyfinSection,
} from '../lib/mediaRoutes';
import { dedupeAlbumsByNameYear } from '../lib/musicArtistMatch';
import {
  dedupeSessionsByDeviceFamily,
  friendlySyncDeviceLabel,
  jellyfinSyncDeviceFamily,
  JELLYFIN_SYNC_UI_ENABLED,
} from '../lib/jellyfinSyncDevices';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import {
  messageForLaunchResult,
  readAndroidTvSessionDevice,
  resolveAndroidTvDevice,
  useAndroidTvLaunch,
  type AndroidTvDevicesResponse,
} from '../lib/androidTv';
import {
  messageForRokuLaunchResult,
  readRokuSessionDevice,
  resolveRokuDevice,
  useRokuLaunch,
  type RokuDevicesResponse,
} from '../lib/roku';
import {
  mediaDeviceLabel,
  pickJellyfinRoomSession,
  type HaMediaEntity,
} from '../lib/nowPlaying';
import {
  categorizeMediaPlayer,
  mediaPlayerCategoryTier,
  mediaPlayerVisibleInControls,
} from '../lib/mediaPlayerSpeakers';
import {
  JELLYFIN_PAGE,
  MUSIC_LETTERS,
  artistHasImage,
  dedupeArtistsByName,
  musicBrowseFromLocation,
  sortAlbumsByYearName,
  trackLabel,
  type Item,
  type ItemList,
  type MusicNavState,
  type Session,
} from './jellyfinMediaTypes';

export default function JellyfinTab() {
  const location = useLocation();
  const navigate = useNavigate();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobile = useMediaQuery(MOBILE_MQ) && !isKiosk;
  const section = jellyfinSectionFromPath(location.pathname);
  const musicBrowse = musicBrowseFromLocation(
    location.pathname,
    location.search,
    location.state
  );
  const musicLetter = musicBrowse?.letter || 'A';
  /** Immediate chrome selection (URL). */
  const selectedContentKey =
    section !== 'music' || !musicBrowse
      ? section
      : musicBrowse.level === 'artists'
        ? `music:artists:${musicBrowse.letter}`
        : musicBrowse.level === 'albums'
          ? `music:albums:${musicBrowse.artistId}`
          : `music:tracks:${musicBrowse.artistId}:${musicBrowse.albumId}`;
  /** Deferred content id — fetch only after nav chrome settles. */
  const contentKey = useSelectionContentGate(selectedContentKey);
  useInteractionPause(selectedContentKey !== contentKey);
  const contentSection: JellyfinSection = contentKey.startsWith('music:')
    ? 'music'
    : contentKey === 'movies' || contentKey === 'tvshows' || contentKey === 'home'
      ? contentKey
      : 'home';
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncSelected, setSyncSelected] = useState<string[]>([]);
  const [resume, setResume] = useState<Item[]>([]);
  const [nextUp, setNextUp] = useState<Item[]>([]);
  const [latest, setLatest] = useState<Item[]>([]);
  const [views, setViews] = useState<
    Array<{ id: string; name: string; kind: 'movies' | 'tvshows' | 'music' }>
  >([]);
  const [explorerItems, setExplorerItems] = useState<Item[]>([]);
  const [explorerStartIndex, setExplorerStartIndex] = useState(0);
  const [explorerTotal, setExplorerTotal] = useState(0);
  const [explorerLoading, setExplorerLoading] = useState(false);
  /** Progressive artist→album queue still resolving after first tiles paint. */
  const [albumsEnriching, setAlbumsEnriching] = useState(false);
  /** Known albums fetched but not yet painted into the grid. */
  const [albumPendingCount, setAlbumPendingCount] = useState(0);
  const [playTarget, setPlayTarget] = useState<{
    ids: string[];
    title: string;
    audio?: boolean;
  } | null>(null);
  /** Title armed for Sync play / Play on… (video sections — visible chrome, not modal-only). */
  const [syncItem, setSyncItem] = useState<{ ids: string[]; title: string } | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(true);
  const [androidTv, setAndroidTv] = useState<AndroidTvDevicesResponse | null>(null);
  const [haEntities, setHaEntities] = useState<HaMediaEntity[]>([]);
  const [tvSessionId] = useState<string | null>(
    () => readRokuSessionDevice() || readAndroidTvSessionDevice()
  );
  const tvLaunch = useAndroidTvLaunch();
  const browseGenRef = useRef(0);
  const prevSelectedContentKeyRef = useRef(selectedContentKey);
  const preferredName = cfg?.jellyfin?.preferredDeviceName || 'Rivendell';
  const roomSession = useMemo(() => {
    const playing = pickJellyfinRoomSession(sessions, preferredName, { allowAnyFallback: false });
    if (playing) return playing;
    const needle = preferredName.toLowerCase();
    return (
      sessions.find((s) => (s.DeviceName || '').toLowerCase().includes(needle)) ||
      sessions.find((s) => /rock.?u|game.?room|rivendell/i.test(s.DeviceName || '')) ||
      null
    );
  }, [sessions, preferredName]);

  const [rokuLib, setRokuLib] = useState<RokuDevicesResponse | null>(null);
  const rokuLaunchLib = useRokuLaunch();
  useEffect(() => {
    void api<RokuDevicesResponse>('/api/roku/devices')
      .then(setRokuLib)
      .catch(() => setRokuLib(null));
  }, []);

  const preferredTvId = cfg?.preferredTv || rokuLib?.preferredTv || androidTv?.preferredTv || null;
  const rokuDevice = resolveRokuDevice(rokuLib?.devices, preferredTvId, tvSessionId);
  const androidDevice = resolveAndroidTvDevice(
    androidTv?.devices,
    preferredTvId,
    tvSessionId
  );
  const tvKind: 'roku' | 'android_tv' | null =
    (tvSessionId && rokuDevice?.id === tvSessionId && 'roku') ||
    (tvSessionId && androidDevice?.id === tvSessionId && 'android_tv') ||
    (preferredTvId && rokuDevice?.id === preferredTvId && 'roku') ||
    (preferredTvId && androidDevice?.id === preferredTvId && 'android_tv') ||
    (rokuDevice && 'roku') ||
    (androidDevice && 'android_tv') ||
    null;
  const tvDevice =
    tvKind === 'roku' ? rokuDevice : tvKind === 'android_tv' ? androidDevice : null;
  const tvChoices = [
    ...(rokuLib?.devices || [])
      .filter((d) => d.enabled !== false)
      .map((d) => ({ id: d.id, name: d.name, kind: 'roku' as const })),
    ...(androidTv?.devices || [])
      .filter((d) => d.enabled !== false)
      .map((d) => ({ id: d.id, name: `${d.name} (Android TV)`, kind: 'android_tv' as const })),
  ];
  const haAllowlist = cfg?.homeAssistant?.mediaPlayers || [];

  type VideoTarget = {
    key: string;
    label: string;
    kind: 'session' | 'tv' | 'ha' | 'roku';
    sessionId?: string;
    deviceId?: string;
    entityId?: string;
    family: string;
  };

  const tvMeta = useMemo(
    () => tvChoices.map((d) => ({ id: d.id, name: d.name, kind: d.kind })),
    [tvChoices]
  );

  /**
   * Sync chips = Jellyfin /Sessions only (what the server can Pause/Seek),
   * one per physical box, labeled with Rock U / Power Crystal when we know them.
   */
  const syncPlayTargets = useMemo(() => {
    const list: VideoTarget[] = [];
    for (const s of dedupeSessionsByDeviceFamily(sessions)) {
      const raw = (s.DeviceName || s.Client || 'Jellyfin session').trim() || 'Jellyfin session';
      const family = jellyfinSyncDeviceFamily(raw);
      const matchedTv = tvMeta.find(
        (d) =>
          jellyfinSyncDeviceFamily(d.id) === family || jellyfinSyncDeviceFamily(d.name) === family
      );
      list.push({
        key: `session:${s.Id}`,
        label: friendlySyncDeviceLabel(family, raw, tvMeta),
        kind: 'session',
        sessionId: s.Id,
        deviceId: matchedTv?.id,
        family,
      });
    }
    return list;
  }, [sessions, tvMeta]);

  /** Play on… modal: JF sessions (friendly) + TVs that do not already have a session. */
  const videoPlayTargets = useMemo(() => {
    const byFamily = new Map<string, VideoTarget>();
    for (const t of syncPlayTargets) byFamily.set(t.family, { ...t });
    for (const d of tvChoices) {
      const family = jellyfinSyncDeviceFamily(d.id) || jellyfinSyncDeviceFamily(d.name);
      if (byFamily.has(family)) continue;
      byFamily.set(family, {
        key: `${d.kind}:${d.id}`,
        label: d.name,
        kind: d.kind === 'roku' ? 'roku' : 'tv',
        deviceId: d.id,
        family,
      });
    }
    return [...byFamily.values()];
  }, [syncPlayTargets, tvChoices]);

  /**
   * Music is audio-only — cast to any HA media_player (speakers, hubs, TVs),
   * plus live Jellyfin sessions for full album queues.
   */
  const musicPlayTargets = useMemo(() => {
    const list: Array<{
      key: string;
      label: string;
      kind: 'session' | 'tv' | 'ha';
      sessionId?: string;
      deviceId?: string;
      entityId?: string;
    }> = [];
    const haList = (haEntities || []).filter((e) => {
      if (e.domain !== 'media_player' || e.unavailable) return false;
      return mediaPlayerVisibleInControls(
        e.entity_id,
        haAllowlist,
        e.attributes?.friendly_name || e.name,
        e.attributes?.device_class
      );
    });
    const sortedHa = [...haList].sort((a, b) => {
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
    for (const e of sortedHa) {
      list.push({
        key: `ha:${e.entity_id}`,
        label: mediaDeviceLabel(e),
        kind: 'ha',
        entityId: e.entity_id,
      });
    }
    const seenLabels = new Set(list.map((t) => t.label.toLowerCase()));
    for (const s of sessions) {
      const label = (s.DeviceName || s.Client || 'Jellyfin session').trim() || 'Jellyfin session';
      const dedupe = label.toLowerCase();
      if (seenLabels.has(dedupe)) continue;
      seenLabels.add(dedupe);
      list.push({
        key: `session:${s.Id}`,
        label,
        kind: 'session',
        sessionId: s.Id,
      });
    }
    return list;
  }, [haEntities, haAllowlist, sessions]);

  const playTargets = (playTarget?.audio ?? section === 'music')
    ? musicPlayTargets
    : videoPlayTargets;

  const sharedPlaybackCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of dedupeSessionsByDeviceFamily(sessions)) {
      const id = s.NowPlayingItem?.Id;
      if (!id) continue;
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    let best = 0;
    for (const n of counts.values()) if (n > best) best = n;
    return best;
  }, [sessions]);

  const refresh = async (isInitial = false) => {
    try {
      const config = await api<ServicesConfig>('/api/health/config');
      setCfg(config);
      const [sess, res, next, late, tv, viewData, ha] = await Promise.all([
        api<Session[]>('/api/jellyfin/sessions'),
        api<ItemList>('/api/jellyfin/resume'),
        api<ItemList>('/api/jellyfin/nextup'),
        api<Item[] | ItemList>('/api/jellyfin/latest'),
        api<AndroidTvDevicesResponse>('/api/android-tv/devices').catch(() => null),
        api<{ views: Array<{ id: string; name: string; kind: 'movies' | 'tvshows' | 'music' }> }>(
          '/api/jellyfin/views'
        ).catch(() => ({ views: [] })),
        api<{ entities: HaMediaEntity[] }>('/api/ha/entities').catch(() => ({
          entities: [] as HaMediaEntity[],
        })),
      ]);
      setSessions(Array.isArray(sess) ? sess : []);
      setResume(res.Items || []);
      setNextUp(next.Items || []);
      setLatest(Array.isArray(late) ? late : late.Items || []);
      setAndroidTv(tv);
      setViews(viewData.views || []);
      setHaEntities(ha.entities || []);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (isInitial) setLoading(false);
    }
  };

  const loadExplorerPage = async (opts: {
    kind: 'movies' | 'tvshows' | 'music';
    startIndex: number;
    letter?: string;
    parentId?: string;
    includeItemTypes?: string;
    sortBy?: string;
    recursive?: boolean;
    dedupeArtists?: boolean;
  }) => {
    const gen = ++browseGenRef.current;
    setExplorerLoading(true);
    try {
      const view = views.find((v) => v.kind === opts.kind);
      const parentId = opts.parentId || view?.id;
      if (!parentId) {
        if (gen !== browseGenRef.current) return;
        setMsg(`No ${opts.kind} library found on Jellyfin`);
        setExplorerItems([]);
        setExplorerTotal(0);
        return;
      }
      const pageSize = JELLYFIN_PAGE[opts.kind];
      const include =
        opts.includeItemTypes ||
        (opts.kind === 'movies' ? 'Movie' : opts.kind === 'tvshows' ? 'Series' : 'MusicArtist');
      const params = new URLSearchParams({
        limit: String(pageSize),
        startIndex: String(opts.startIndex),
        includeItemTypes: include,
      });
      if (opts.sortBy) params.set('sortBy', opts.sortBy);
      if (opts.recursive === false) params.set('recursive', 'false');
      if (opts.kind === 'music' && !opts.parentId && opts.letter) {
        if (opts.letter === '#') params.set('nameLessThan', 'A');
        else params.set('nameStartsWith', opts.letter);
      }
      const data = await api<ItemList>(
        `/api/jellyfin/library/${encodeURIComponent(parentId)}/items?${params}`
      );
      if (gen !== browseGenRef.current) return;
      let items = data.Items || [];
      if (opts.dedupeArtists) items = dedupeArtistsByName(items);
      setExplorerItems(items);
      setExplorerStartIndex(opts.startIndex);
      setExplorerTotal(
        typeof data.TotalRecordCount === 'number'
          ? data.TotalRecordCount
          : opts.startIndex + items.length
      );
      setMsg('');
    } catch (err) {
      if (gen !== browseGenRef.current) return;
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === browseGenRef.current) setExplorerLoading(false);
    }
  };

  const loadArtistAlbums = async (
    artistId: string,
    artistName: string,
    albumCountHint = 0
  ) => {
    const gen = ++browseGenRef.current;
    setExplorerLoading(true);
    setExplorerStartIndex(0);
    setExplorerItems([]);
    setExplorerTotal(0);
    setAlbumsEnriching(true);
    setAlbumPendingCount(0);

    const albumsUrl = `/api/jellyfin/music/artists/${encodeURIComponent(artistId)}/albums`;
    const withName = (params: URLSearchParams) => {
      if (artistName && artistName !== 'Artist') params.set('name', artistName);
      return params;
    };

    /** All raw Jellyfin album rows gathered so far (pre-dedupe). */
    const albumById = new Map<string, Item>();
    /** Preferred album ids already painted into the grid. */
    const revealedIds = new Set<string>();
    /** Local pending slots; mirrored to React for placeholder tiles. */
    let pending = 0;
    let hintActive = albumCountHint > 0;
    if (hintActive) {
      pending = albumCountHint;
      setAlbumPendingCount(pending);
      setExplorerLoading(false);
    }

    const stillActive = () => gen === browseGenRef.current;
    const winnersNow = () =>
      sortAlbumsByYearName(dedupeAlbumsByNameYear([...albumById.values()]));
    const commitRevealed = () => {
      if (!stillActive()) return;
      const winners = winnersNow();
      const shown = winners.filter((w) => revealedIds.has(w.Id));
      setExplorerItems(shown);
      setExplorerTotal(winners.length + pending);
    };
    const setPending = (next: number) => {
      pending = Math.max(0, next);
      if (!stillActive()) return;
      setAlbumPendingCount(pending);
      commitRevealed();
    };

    /** Merge a batch, fuzzy-dedupe, then reveal new preferred albums one at a time. */
    const paintQueue = async (batch: Item[]) => {
      for (const item of batch) {
        if (!item?.Id) continue;
        albumById.set(item.Id, item);
      }
      if (!stillActive()) return;

      const winners = winnersNow();
      const winnerIds = new Set(winners.map((w) => w.Id));
      for (const id of [...revealedIds]) {
        if (!winnerIds.has(id)) revealedIds.delete(id);
      }
      const fresh = winners.filter((w) => !revealedIds.has(w.Id));

      if (hintActive) {
        hintActive = false;
        setPending(fresh.length);
      } else if (fresh.length) {
        setPending(pending + fresh.length);
      } else {
        // Preference swaps among already-revealed albums (same title, better row).
        commitRevealed();
      }
      setExplorerLoading(false);

      for (const item of fresh) {
        if (!stillActive()) return;
        revealedIds.add(item.Id);
        setPending(pending - 1);
        await yieldToMain(32);
      }
    };

    try {
      const children = await api<ItemList>(
        `${albumsUrl}?${withName(new URLSearchParams({ scope: 'children' }))}`
      );
      if (!stillActive()) return;
      await paintQueue(children.Items || []);

      const tagged = await api<ItemList>(
        `${albumsUrl}?${withName(new URLSearchParams({ scope: 'tagged' }))}`
      );
      if (!stillActive()) return;
      await paintQueue(tagged.Items || []);

      const siblings = await api<ItemList>(
        `${albumsUrl}?${withName(new URLSearchParams({ scope: 'siblings' }))}`
      );
      if (!stillActive()) return;
      const siblingIds = (siblings.ArtistIds || []).filter((id) => id && id !== artistId);

      for (const siblingId of siblingIds) {
        if (!stillActive()) return;
        const params = withName(
          new URLSearchParams({ scope: 'for', forId: siblingId })
        );
        const more = await api<ItemList>(`${albumsUrl}?${params}`);
        if (!stillActive()) return;
        await paintQueue(more.Items || []);
      }

      // Authoritative full merge (sibling combine + fuzzy album dedupe) as final reconcile.
      if (!stillActive()) return;
      const reconcile = await api<ItemList>(
        `${albumsUrl}?${withName(
          new URLSearchParams({ scope: 'all', limit: '240', startIndex: '0' })
        )}`
      );
      if (!stillActive()) return;
      albumById.clear();
      for (const item of reconcile.Items || []) {
        if (item?.Id) albumById.set(item.Id, item);
      }
      const finalWinners = winnersNow();
      revealedIds.clear();
      for (const item of finalWinners) revealedIds.add(item.Id);
      pending = 0;
      setAlbumPendingCount(0);
      setExplorerItems(finalWinners);
      setExplorerTotal(
        typeof reconcile.TotalRecordCount === 'number'
          ? reconcile.TotalRecordCount
          : finalWinners.length
      );
      setMsg('');
    } catch (err) {
      if (!stillActive()) return;
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (stillActive()) {
        setExplorerLoading(false);
        setAlbumsEnriching(false);
        setAlbumPendingCount(0);
        const merged = winnersNow();
        if (merged.length) {
          setExplorerItems(merged);
          setExplorerTotal(merged.length);
        }
      }
    }
  };

  const loadAlbumTracks = async (
    albumId: string,
    opts: { albumName?: string; artistName?: string; year?: number; startIndex: number }
  ) => {
    const gen = ++browseGenRef.current;
    setExplorerLoading(true);
    try {
      const pageSize = 48;
      const params = new URLSearchParams({
        limit: String(pageSize),
        startIndex: String(opts.startIndex),
      });
      if (opts.albumName && opts.albumName !== 'Album') params.set('name', opts.albumName);
      if (opts.artistName && opts.artistName !== 'Artist') {
        params.set('artistName', opts.artistName);
      }
      if (opts.year && opts.year > 0) params.set('year', String(opts.year));
      const data = await api<ItemList>(
        `/api/jellyfin/music/albums/${encodeURIComponent(albumId)}/tracks?${params}`
      );
      if (gen !== browseGenRef.current) return;
      const items = data.Items || [];
      setExplorerItems(items);
      setExplorerStartIndex(opts.startIndex);
      setExplorerTotal(
        typeof data.TotalRecordCount === 'number'
          ? data.TotalRecordCount
          : opts.startIndex + items.length
      );
      setMsg('');
    } catch (err) {
      if (gen !== browseGenRef.current) return;
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      if (gen === browseGenRef.current) setExplorerLoading(false);
    }
  };

  const jellyfinPageReady = usePageEnterGate();
  useMountAfterInteraction(() => {
    void refresh(true);
  });
  useEffect(() => {
    if (!jellyfinPageReady) return;
    const id = setInterval(() => {
      if (isInteractionPaused()) return;
      void refresh(false);
    }, 8000);
    return () => clearInterval(id);
  }, [jellyfinPageReady]);

  /** Clear album grid on drill-in; abort progressive album resolve when leaving albums. */
  useEffect(() => {
    const prev = prevSelectedContentKeyRef.current;
    prevSelectedContentKeyRef.current = selectedContentKey;

    if (selectedContentKey.startsWith('music:albums:')) {
      browseGenRef.current += 1;
      setExplorerItems([]);
      setExplorerTotal(0);
      setExplorerStartIndex(0);
      setExplorerLoading(true);
      setAlbumsEnriching(false);
      setAlbumPendingCount(0);
      const viewport = document.querySelector(
        '.panel__body .scroll-jump__viewport'
      ) as HTMLElement | null;
      if (viewport) viewport.scrollTop = 0;
      window.scrollTo(0, 0);
      return;
    }
    if (selectedContentKey.startsWith('music:tracks:')) {
      browseGenRef.current += 1;
      setExplorerItems([]);
      setExplorerTotal(0);
      setExplorerStartIndex(0);
      setExplorerLoading(true);
      setAlbumsEnriching(false);
      setAlbumPendingCount(0);
      return;
    }
    if (prev.startsWith('music:albums:')) {
      browseGenRef.current += 1;
      setAlbumsEnriching(false);
      setAlbumPendingCount(0);
      setExplorerItems([]);
      setExplorerTotal(0);
      setExplorerLoading(true);
    }
  }, [selectedContentKey]);

  const moviesViewId = views.find((v) => v.kind === 'movies')?.id || '';
  const tvViewId = views.find((v) => v.kind === 'tvshows')?.id || '';
  const musicViewId = views.find((v) => v.kind === 'music')?.id || '';
  const albumArtistName =
    musicBrowse && (musicBrowse.level === 'albums' || musicBrowse.level === 'tracks')
      ? musicBrowse.artistName
      : '';
  const albumArtistId =
    musicBrowse && (musicBrowse.level === 'albums' || musicBrowse.level === 'tracks')
      ? musicBrowse.artistId
      : '';

  const albumTrackName =
    musicBrowse?.level === 'tracks' ? musicBrowse.albumName : '';
  const albumTrackArtist =
    musicBrowse?.level === 'tracks' ? musicBrowse.artistName : '';
  const albumCountHint =
    musicBrowse?.level === 'albums' ? musicBrowse.albumCountHint || 0 : 0;

  useEffect(() => {
    if (contentKey === 'home') {
      setExplorerItems([]);
      setExplorerTotal(0);
      setExplorerStartIndex(0);
      setExplorerLoading(false);
      return;
    }
    if (contentSection === 'movies' || contentSection === 'tvshows') {
      const viewId = contentSection === 'movies' ? moviesViewId : tvViewId;
      if (!viewId) {
        setExplorerLoading(true);
        return;
      }
      void loadExplorerPage({ kind: contentSection, startIndex: 0 });
      return () => {
        browseGenRef.current += 1;
      };
    }
    if (contentSection !== 'music') return;

    if (contentKey.startsWith('music:artists:')) {
      if (!musicViewId) {
        setExplorerLoading(true);
        return;
      }
      void loadExplorerPage({
        kind: 'music',
        startIndex: 0,
        letter: contentKey.slice('music:artists:'.length) || 'A',
        dedupeArtists: true,
      });
      return () => {
        browseGenRef.current += 1;
      };
    }
    if (contentKey.startsWith('music:albums:')) {
      const artistId = contentKey.slice('music:albums:'.length);
      const name = albumArtistId === artistId ? albumArtistName : '';
      const hint = albumArtistId === artistId ? albumCountHint : 0;
      void loadArtistAlbums(artistId, name, hint);
      return () => {
        browseGenRef.current += 1;
      };
    }
    if (contentKey.startsWith('music:tracks:')) {
      const rest = contentKey.slice('music:tracks:'.length);
      const colon = rest.indexOf(':');
      const albumId = colon > 0 ? rest.slice(colon + 1) : '';
      if (!albumId) return;
      void loadAlbumTracks(albumId, {
        startIndex: 0,
        albumName: albumTrackName,
        artistName: albumTrackArtist,
      });
      return () => {
        browseGenRef.current += 1;
      };
    }
  }, [
    contentKey,
    contentSection,
    moviesViewId,
    tvViewId,
    musicViewId,
    albumArtistId,
    albumArtistName,
    albumCountHint,
    albumTrackName,
    albumTrackArtist,
  ]);

  const playQueue = async (itemIds: string[], title?: string, targetKey?: string) => {
    const ids = itemIds.filter(Boolean);
    if (!ids.length) return;
    setMsg('');
    const audio = section === 'music' || Boolean(playTarget?.audio);
    const targets = audio ? musicPlayTargets : videoPlayTargets;
    const target = targetKey
      ? targets.find((t) => t.key === targetKey)
      : targets[0] || null;

    if (target?.kind === 'ha' && target.entityId) {
      try {
        const r = await api<{
          ok: boolean;
          title?: string;
          artist?: string;
          trackCount?: number;
        }>('/api/jellyfin/cast', {
          method: 'POST',
          body: JSON.stringify({
            itemIds: ids,
            entityId: target.entityId,
            albumTitle: title || undefined,
          }),
        });
        const multi =
          typeof r.trackCount === 'number' && r.trackCount > 1
            ? ` · ${r.trackCount} tracks`
            : '';
        setMsg(`Playing “${r.title || title || 'track'}” on ${target.label}${multi}`);
        setPlayTarget(null);
        await refresh(false);
        return;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    if (target?.kind === 'session' && target.sessionId) {
      try {
        await api(`/api/jellyfin/sessions/${encodeURIComponent(target.sessionId)}/playing`, {
          method: 'POST',
          body: JSON.stringify({ itemIds: ids, playCommand: 'PlayNow' }),
        });
        setMsg(
          ids.length > 1
            ? `Playing ${ids.length} tracks on ${target.label}`
            : `Playing on ${target.label}`
        );
        setPlayTarget(null);
        await refresh(false);
        return;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : String(err));
      }
    }

    if (!targetKey && !audio && roomSession) {
      try {
        await api(`/api/jellyfin/sessions/${encodeURIComponent(roomSession.Id)}/playing`, {
          method: 'POST',
          body: JSON.stringify({ itemIds: ids, playCommand: 'PlayNow' }),
        });
        setMsg(
          ids.length > 1
            ? `Playing ${ids.length} tracks on ${roomSession.DeviceName || preferredName}`
            : `Playing on ${roomSession.DeviceName || preferredName}`
        );
        setPlayTarget(null);
        await refresh(false);
        return;
      } catch (err) {
        setMsg(err instanceof Error ? err.message : String(err));
      }
    }

    if (!audio) {
      const deviceId = target?.deviceId || tvDevice?.id;
      const kind =
        target?.kind === 'roku'
          ? 'roku'
          : target?.kind === 'tv'
            ? 'android_tv'
            : tvKind;
      const launchInput = {
        deviceId: deviceId!,
        mediaId: ids[0]!,
        mediaType: 'movie' as const,
        provider: 'jellyfin' as const,
        title: title || 'Jellyfin',
        jellyfinId: ids[0],
      };
      if (deviceId && kind === 'roku' && rokuLib?.enabled !== false) {
        const r = await rokuLaunchLib.launch(launchInput);
        if (r) {
          setMsg(
            ids.length > 1
              ? `${messageForRokuLaunchResult(r)} (TV opens first track — use a Jellyfin session for full album queue)`
              : messageForRokuLaunchResult(r)
          );
          setPlayTarget(null);
        } else if (rokuLaunchLib.error) {
          setMsg(rokuLaunchLib.error);
        }
        return;
      }
      if (deviceId && kind === 'android_tv' && androidTv?.enabled) {
        const r = await tvLaunch.launch(launchInput);
        if (r) {
          setMsg(
            ids.length > 1
              ? `${messageForLaunchResult(r)} (TV opens first track — use a Jellyfin session for full album queue)`
              : messageForLaunchResult(r)
          );
          setPlayTarget(null);
        } else if (tvLaunch.error) {
          setMsg(tvLaunch.error);
        }
        return;
      }
    }

    setMsg(
      audio
        ? 'No castable speakers or Jellyfin sessions found'
        : `Open Jellyfin on “${preferredName}” (or enable Roku / Android TV) to play`
    );
  };

  const requestPlayQueue = (itemIds: string[], title: string) => {
    const ids = itemIds.filter(Boolean);
    if (!ids.length) return;
    const audio = section === 'music';
    const targets = audio ? musicPlayTargets : videoPlayTargets;
    if (targets.length <= 1) {
      void playQueue(ids, title, targets[0]?.key);
      return;
    }
    setPlayTarget({ ids, title, audio });
  };

  const selectSyncItem = (itemId: string, title: string) => {
    const id = String(itemId || '').trim();
    if (!id) return;
    setSyncItem({ ids: [id], title });
    setMsg('');
  };

  const toggleSyncTarget = (key: string) => {
    setSyncSelected((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const buildSyncTargets = () => {
    return syncSelected
      .map((key) => syncPlayTargets.find((t) => t.key === key))
      .filter(Boolean)
      .map((t) => {
        const row: {
          sessionId?: string;
          label?: string;
          rokuDeviceId?: string;
          androidTvDeviceId?: string;
        } = { label: t!.label };
        if (t!.sessionId) row.sessionId = t!.sessionId;
        if (t!.deviceId) {
          const tv = tvMeta.find((d) => d.id === t!.deviceId);
          if (tv?.kind === 'roku' || t!.family === 'rock-u') row.rokuDeviceId = t!.deviceId;
          else row.androidTvDeviceId = t!.deviceId;
        }
        return row;
      });
  };

  const runSyncPlay = async (mode: 'launch_and_align' | 'align_only') => {
    const itemId = syncItem?.ids[0];
    if (mode === 'launch_and_align' && !itemId) {
      setMsg('Tap a title first, then Sync play');
      return;
    }
    const targets = buildSyncTargets();
    if (mode === 'launch_and_align' && targets.length < 2) {
      setMsg('Select at least two devices for Sync play');
      return;
    }
    setSyncBusy(true);
    setMsg('');
    try {
      const r = await api<{ message?: string }>('/api/jellyfin/sync-play', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          itemId: itemId || undefined,
          targets: targets.length ? targets : undefined,
          autoDetect: true,
        }),
      });
      setMsg(r.message || (mode === 'launch_and_align' ? 'Synced play' : 'Timelines synced'));
      await refresh(false);
    } catch (err) {
      setMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const requestPlay = (itemId: string, title: string) => {
    if (section === 'music') {
      requestPlayQueue([itemId], title);
      return;
    }
    // Arm sync title and keep single-device Play on… available.
    selectSyncItem(itemId, title);
    requestPlayQueue([itemId], title);
  };

  const playCurrentAlbum = async () => {
    if (!musicBrowse || musicBrowse.level !== 'tracks') return;
    let ids = explorerItems.map((i) => i.Id);
    if (explorerTotal > ids.length) {
      try {
        const params = new URLSearchParams({
          limit: '100',
          startIndex: '0',
          name: musicBrowse.albumName,
          artistName: musicBrowse.artistName,
        });
        const data = await api<ItemList>(
          `/api/jellyfin/music/albums/${encodeURIComponent(musicBrowse.albumId)}/tracks?${params}`
        );
        ids = (data.Items || []).map((i) => i.Id);
      } catch (err) {
        setMsg(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    if (!ids.length) {
      setMsg('No tracks to play on this album.');
      return;
    }
    requestPlayQueue(ids, musicBrowse.albumName);
  };

  const itemLabel = (item: Item) =>
    item.SeriesName ? `${item.SeriesName} — ${item.Name}` : item.Name || 'Untitled';

  const sectionLabels: Record<JellyfinSection, string> = {
    home: 'Home',
    movies: 'Movies',
    tvshows: 'TV Shows',
    music: 'Music',
  };
  const pageSize =
    section === 'music' && musicBrowse?.level === 'tracks'
      ? 48
      : section === 'movies' || section === 'tvshows' || section === 'music'
        ? JELLYFIN_PAGE[section]
        : 20;
  const musicLevel = musicBrowse?.level || 'artists';
  const gridClass =
    section === 'music'
      ? musicLevel === 'tracks'
        ? 'jellyfin-hub__grid jellyfin-hub__grid--tracks'
        : 'jellyfin-hub__grid jellyfin-hub__grid--square jellyfin-hub__grid--music'
      : section === 'movies' || section === 'tvshows'
        ? `jellyfin-hub__grid jellyfin-hub__grid--${section === 'movies' ? 'movies' : 'tv'}`
        : 'jellyfin-hub__grid';

  const goSection = (next: JellyfinSection) => {
    if (next === 'music') {
      navigate(appPath('/media/jellyfin/music?letter=A'));
      return;
    }
    navigate(pathForJellyfinSection(next));
  };

  const goMusicLetter = (letter: string) => {
    navigate(appPath(`/media/jellyfin/music?letter=${encodeURIComponent(letter)}`));
  };

  const openArtist = (item: Item) => {
    const albumCountHint =
      typeof item.ChildCount === 'number' && item.ChildCount > 0
        ? item.ChildCount
        : undefined;
    navigate(appPath(`/media/jellyfin/music/artist/${encodeURIComponent(item.Id)}`), {
      state: {
        artistName: item.Name || 'Artist',
        letter: musicLetter,
        ...(albumCountHint ? { albumCountHint } : {}),
      } satisfies MusicNavState,
    });
  };

  const openAlbum = (item: Item) => {
    if (!musicBrowse || musicBrowse.level === 'artists') return;
    navigate(
      appPath(
        `/media/jellyfin/music/artist/${encodeURIComponent(musicBrowse.artistId)}/album/${encodeURIComponent(item.Id)}`
      ),
      {
        state: {
          artistName: musicBrowse.artistName,
          albumName: item.Name || 'Album',
          letter: musicBrowse.letter,
        } satisfies MusicNavState,
      }
    );
  };

  const onBrowseTileClick = (item: Item) => {
    if (section === 'music' && musicBrowse) {
      if (musicBrowse.level === 'artists') {
        openArtist(item);
        return;
      }
      if (musicBrowse.level === 'albums') {
        openAlbum(item);
        return;
      }
      requestPlay(item.Id, trackLabel(item));
      return;
    }
    requestPlay(item.Id, itemLabel(item));
  };

  const browseEmptyLabel = () => {
    if (section !== 'music' || !musicBrowse) return 'No items in this library.';
    if (musicBrowse.level === 'artists') return `No artists for “${musicLetter}”.`;
    if (musicBrowse.level === 'albums') {
      return `No albums for ${musicBrowse.artistName}.`;
    }
    return `No tracks on ${musicBrowse.albumName}.`;
  };

  const reloadBrowsePage = (startIndex: number) => {
    if (section === 'movies' || section === 'tvshows') {
      void loadExplorerPage({ kind: section, startIndex });
      return;
    }
    if (section !== 'music' || !musicBrowse) return;
    if (musicBrowse.level === 'artists') {
      void loadExplorerPage({
        kind: 'music',
        startIndex,
        letter: musicLetter,
        dedupeArtists: true,
      });
      return;
    }
    if (musicBrowse.level === 'albums') {
      void loadArtistAlbums(
        musicBrowse.artistId,
        musicBrowse.artistName,
        musicBrowse.albumCountHint || 0
      );
      return;
    }
    void loadAlbumTracks(musicBrowse.albumId, {
      startIndex,
      albumName: musicBrowse.albumName,
      artistName: musicBrowse.artistName,
    });
  };

  const selectionPending = selectedContentKey !== contentKey;
  const albumPlaceholdersActive =
    musicBrowse?.level === 'albums' &&
    contentKey.startsWith('music:albums:') &&
    selectedContentKey.startsWith('music:albums:') &&
    albumPendingCount > 0;
  const stageLoading =
    loading ||
    selectionPending ||
    (section !== 'home' && explorerLoading && !albumPlaceholdersActive);
  const showHome = contentKey === 'home' && !loading;
  const showBrowse = contentKey !== 'home';
  const showMusicLetters = section === 'music' && musicBrowse?.level === 'artists';
  const showMusicTrail = section === 'music' && musicBrowse && musicBrowse.level !== 'artists';
  const showSyncBar = JELLYFIN_SYNC_UI_ENABLED && section !== 'music';
  const browsePaginated =
    showBrowse &&
    (section === 'movies' ||
      section === 'tvshows' ||
      (section === 'music' &&
        (musicBrowse?.level === 'artists' || musicBrowse?.level === 'tracks'))) &&
    explorerTotal > pageSize;
  const pagerLabel = browsePaginated
    ? `${explorerStartIndex + 1}–${Math.min(
        explorerStartIndex + explorerItems.length,
        explorerTotal
      )} of ${explorerTotal}`
    : undefined;
  /** Kiosk drawer + mobile OSK row host Prev/Next; top-nav keeps an inline pager. */
  const dockPagerInShell = isKiosk || isMobile;
  useRegisterPagePager({
    active: dockPagerInShell && browsePaginated,
    canPrev: explorerStartIndex > 0 && !explorerLoading && !selectionPending,
    canNext:
      explorerStartIndex + pageSize < explorerTotal &&
      !explorerLoading &&
      !selectionPending,
    onPrev: () => reloadBrowsePage(Math.max(0, explorerStartIndex - pageSize)),
    onNext: () => reloadBrowsePage(explorerStartIndex + pageSize),
    label: pagerLabel,
  });
  const showInlinePager = !dockPagerInShell && browsePaginated && !stageLoading;

  return (
    <div className="stack jellyfin-hub">
      {error ? <p className="error">{error}</p> : null}
      {msg ? <p className="muted">{msg}</p> : null}

      <nav className="jellyfin-hub__nav" aria-label="Jellyfin sections">
        {(['home', 'movies', 'tvshows', 'music'] as const).map((s) => {
          const available =
            loading || s === 'home' || views.some((v) => v.kind === s);
          return (
            <button
              key={s}
              type="button"
              className={`jellyfin-hub__nav-link${section === s ? ' jellyfin-hub__nav-link--active' : ''}`}
              disabled={!available && !loading}
              onClick={() => goSection(s)}
            >
              {sectionLabels[s]}
            </button>
          );
        })}
      </nav>

      {showSyncBar ? (
        <div className="jellyfin-hub__sync" aria-label="Jellyfin sync play">
          <div className="jellyfin-hub__sync-actions row">
            <Button
              size="small"
              variant="gold"
              disabled={syncBusy || syncSelected.length < 2 || !syncItem}
              onClick={() => void runSyncPlay('launch_and_align')}
            >
              {syncBusy ? 'Working…' : 'Sync play'}
            </Button>
            <Button size="small" disabled={syncBusy} onClick={() => void runSyncPlay('align_only')}>
              Sync timelines
            </Button>
            <span className="muted jellyfin-hub__sync-status">
              {syncItem ? syncItem.title : 'Tap a title'}
              {sharedPlaybackCount >= 2 ? ' · ready to align' : ''}
            </span>
          </div>
          <div className="jellyfin-hub__sync-devices" role="group" aria-label="Devices">
            {syncPlayTargets.map((t) => {
              const selected = syncSelected.includes(t.key);
              return (
                <button
                  key={t.key}
                  type="button"
                  className={`jellyfin-hub__sync-device${selected ? ' jellyfin-hub__sync-device--selected' : ''}`}
                  aria-pressed={selected}
                  disabled={syncBusy}
                  onClick={() => toggleSyncTarget(t.key)}
                >
                  {selected ? `✓ ${t.label}` : t.label}
                </button>
              );
            })}
            {!syncPlayTargets.length ? (
              <span className="muted jellyfin-hub__sync-empty">
                Open Jellyfin on each TV — devices come from Jellyfin sessions
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {showMusicLetters ? (
        <div className="jellyfin-hub__letters" role="group" aria-label="Artist letter">
          {MUSIC_LETTERS.map((letter) => (
            <button
              key={letter}
              type="button"
              className={`jellyfin-hub__letter${musicLetter === letter ? ' jellyfin-hub__letter--active' : ''}`}
              onClick={() => goMusicLetter(letter)}
            >
              {letter}
            </button>
          ))}
        </div>
      ) : null}

      {showMusicTrail && musicBrowse ? (
        <div className="jellyfin-hub__trail-row">
          <nav className="jellyfin-hub__trail" aria-label="Music browse">
            <button
              type="button"
              className="jellyfin-hub__trail-link"
              onClick={() => goMusicLetter(musicBrowse.letter)}
            >
              Artists ({musicBrowse.letter})
            </button>
            <span className="jellyfin-hub__trail-sep" aria-hidden>
              /
            </span>
            {musicBrowse.level === 'albums' ? (
              <span className="jellyfin-hub__trail-current">{musicBrowse.artistName}</span>
            ) : (
              <>
                <button
                  type="button"
                  className="jellyfin-hub__trail-link"
                  onClick={() =>
                    navigate(
                      appPath(
                        `/media/jellyfin/music/artist/${encodeURIComponent(musicBrowse.artistId)}`
                      ),
                      {
                        state: {
                          artistName: musicBrowse.artistName,
                          letter: musicBrowse.letter,
                        } satisfies MusicNavState,
                      }
                    )
                  }
                >
                  {musicBrowse.artistName}
                </button>
                <span className="jellyfin-hub__trail-sep" aria-hidden>
                  /
                </span>
                <span className="jellyfin-hub__trail-current">{musicBrowse.albumName}</span>
              </>
            )}
          </nav>
          {musicBrowse.level === 'tracks' && !stageLoading && explorerItems.length ? (
            <Button
              size="small"
              variant="gold"
              className="jellyfin-hub__play-album"
              onClick={() => void playCurrentAlbum()}
            >
              Play album
            </Button>
          ) : null}
        </div>
      ) : null}

      <div
        className={`jellyfin-hub__stage${
          stageLoading && !explorerItems.length && !albumPlaceholdersActive
            ? ' jellyfin-hub__stage--empty-load'
            : ''
        }`}
      >
        {stageLoading && !albumPlaceholdersActive ? (
          <div className="jellyfin-hub__browse-mask" aria-live="polite">
            <Loader
              label={
                loading
                  ? 'Loading Jellyfin…'
                  : section === 'home'
                    ? 'Loading…'
                    : musicLevel === 'albums' ||
                        selectedContentKey.startsWith('music:albums:')
                      ? 'Loading albums…'
                      : musicLevel === 'tracks' ||
                          selectedContentKey.startsWith('music:tracks:')
                        ? 'Loading tracks…'
                        : 'Loading library…'
              }
            />
          </div>
        ) : null}

        {showHome && !stageLoading ? (
          <>
            {[
              { title: 'Continue Watching', items: resume },
              { title: 'Next Up', items: nextUp },
              { title: 'Latest', items: latest },
            ].map((block) =>
              block.items.length ? (
                <div key={block.title}>
                  <h3 className="section-title">{block.title}</h3>
                  <div className="media-strip jellyfin-hub__strip">
                    {block.items.slice(0, 8).map((item) => (
                      <button
                        key={item.Id}
                        type="button"
                        className={`media-chip jellyfin-hub__chip${
                          syncItem?.ids[0] === item.Id ? ' jellyfin-hub__chip--selected' : ''
                        }`}
                        aria-pressed={syncItem?.ids[0] === item.Id}
                        onClick={() => requestPlay(item.Id, itemLabel(item))}
                      >
                        <ResponsiveImg
                          src={withAppBase(
                            `/api/jellyfin/items/${encodeURIComponent(item.Id)}/image?maxWidth=280`
                          )}
                          // Strip chips: ~full column on mobile, ~140px on kiosk home strips.
                          widths={isKiosk ? [160, 280] : [120, 240]}
                          sizes={
                            isKiosk
                              ? '140px'
                              : '(max-width: 640px) 30vw, 120px'
                          }
                          srcWidth={isKiosk ? 280 : 240}
                          alt=""
                          width={98}
                          height={70}
                        />
                        <span>{itemLabel(item)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null
            )}
            {!error && !resume.length && !nextUp.length && !latest.length ? (
              <p className="muted">No Jellyfin continue/next-up items right now.</p>
            ) : null}
          </>
        ) : null}

        {showBrowse &&
        !(stageLoading && !explorerItems.length && !albumPlaceholdersActive) ? (
          <div
            className={`jellyfin-hub__browse${stageLoading ? ' jellyfin-hub__browse--gated' : ''}`}
          >
            {!stageLoading && !explorerItems.length && !albumPlaceholdersActive ? (
              <p className="muted">{browseEmptyLabel()}</p>
            ) : null}
            {explorerItems.length > 0 || albumPlaceholdersActive ? (
            <div
              className={`${gridClass}${stageLoading ? ' jellyfin-hub__grid--dim' : ''}`}
            >
              {explorerItems.map((item) => {
                const label =
                  section === 'music' && musicBrowse?.level === 'tracks'
                    ? trackLabel(item)
                    : section === 'music' && musicBrowse?.level === 'albums' && item.ProductionYear
                      ? `${item.Name || 'Untitled'} (${item.ProductionYear})`
                      : itemLabel(item);
                const square = section === 'music' && musicBrowse?.level !== 'tracks';
                const artistBrowse =
                  section === 'music' && musicBrowse?.level === 'artists';
                const artistPlaceholder = withAppBase('/placeholders/artist.svg');
                const useArtistPlaceholder = artistBrowse && !artistHasImage(item);
                const tileSelected =
                  section !== 'music' && syncItem?.ids[0] === item.Id;
                return (
                  <button
                    key={item.Id}
                    type="button"
                    className={`jellyfin-hub__tile${tileSelected ? ' jellyfin-hub__tile--selected' : ''}`}
                    aria-pressed={tileSelected || undefined}
                    onClick={() => onBrowseTileClick(item)}
                  >
                    {musicBrowse?.level === 'tracks' ? null : useArtistPlaceholder ? (
                      <img
                        className="jellyfin-hub__tile-art jellyfin-hub__tile-art--ph"
                        src={artistPlaceholder}
                        alt=""
                        width={240}
                        height={240}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <ResponsiveImg
                        src={withAppBase(
                          `/api/jellyfin/items/${encodeURIComponent(item.Id)}/image?maxWidth=${
                            // Kiosk tiles are ~18vw (~144px) of an 800px canvas; request at least that.
                            square ? (isKiosk ? 320 : 240) : isKiosk ? 360 : 320
                          }`
                        )}
                        widths={
                          square
                            ? isKiosk
                              ? [160, 320]
                              : [120, 240, 360]
                            : isKiosk
                              ? [180, 360]
                              : [160, 320, 480]
                        }
                        // 5-col kiosk ≈ 18vw; mobile 3-col ≈ 30vw. Match CSS width, not a too-small fixed px.
                        sizes={
                          square
                            ? isKiosk
                              ? '16vw'
                              : '(max-width: 640px) 30vw, (max-width: 900px) 22vw, 160px'
                            : isKiosk
                              ? '18vw'
                              : '(max-width: 640px) 30vw, (max-width: 900px) 22vw, 18vw'
                        }
                        srcWidth={square ? (isKiosk ? 320 : 240) : isKiosk ? 360 : 320}
                        alt=""
                        width={square ? 240 : undefined}
                        height={square ? 240 : undefined}
                        onError={
                          artistBrowse
                            ? (e) => {
                                const el = e.currentTarget;
                                el.onerror = null;
                                el.removeAttribute('srcset');
                                el.removeAttribute('sizes');
                                el.src = artistPlaceholder;
                              }
                            : undefined
                        }
                      />
                    )}
                    <span>{label}</span>
                  </button>
                );
              })}
              {albumPlaceholdersActive
                ? Array.from({ length: Math.min(albumPendingCount, 48) }, (_, i) => (
                    <div
                      key={`album-pending-${i}`}
                      className="jellyfin-hub__tile jellyfin-hub__tile--pending"
                      aria-hidden
                    >
                      <div className="jellyfin-hub__tile-skel" />
                      <span className="jellyfin-hub__tile-skel-label" />
                    </div>
                  ))
                : null}
            </div>
            ) : null}
            {albumsEnriching &&
            musicBrowse?.level === 'albums' &&
            contentKey.startsWith('music:albums:') &&
            selectedContentKey.startsWith('music:albums:') &&
            explorerItems.length > 0 &&
            !albumPlaceholdersActive ? (
              <div
                className="jellyfin-hub__enrich"
                role="status"
                aria-live="polite"
                aria-label="Looking for more albums"
              >
                <span className="jellyfin-hub__enrich-ring" aria-hidden />
                <div className="jellyfin-hub__enrich-copy">
                  <span className="jellyfin-hub__enrich-title">Looking for more albums…</span>
                  <span className="jellyfin-hub__enrich-meta">
                    {explorerItems.length} loaded
                  </span>
                </div>
              </div>
            ) : null}
            {showInlinePager ? (
              <div className="jellyfin-hub__pager row">
                <Button
                  size="small"
                  disabled={explorerStartIndex <= 0 || explorerLoading}
                  onClick={() =>
                    reloadBrowsePage(Math.max(0, explorerStartIndex - pageSize))
                  }
                >
                  Prev
                </Button>
                <span className="muted jellyfin-hub__pager-label">{pagerLabel}</span>
                <Button
                  size="small"
                  disabled={explorerStartIndex + pageSize >= explorerTotal || explorerLoading}
                  onClick={() => reloadBrowsePage(explorerStartIndex + pageSize)}
                >
                  Next
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {playTarget ? (
        <div
          className="jellyfin-hub__modal"
          role="dialog"
          aria-modal="true"
          aria-label="Play on device"
          onClick={() => setPlayTarget(null)}
        >
          <div className="jellyfin-hub__modal-card" onClick={(e) => e.stopPropagation()}>
            <h3>Play on…</h3>
            <p className="muted">{playTarget.title}</p>
            <ScrollJumpPane
              className="scroll-jump--modal jellyfin-hub__modal-scroll"
              disableJumps={isMobile}
            >
              <div
                className={
                  playTarget.audio
                    ? 'jellyfin-hub__modal-list jellyfin-hub__modal-list--grid'
                    : 'jellyfin-hub__modal-list'
                }
              >
                {playTargets.map((t) => (
                  <Button
                    key={t.key}
                    variant="gold"
                    className="jellyfin-hub__modal-target"
                    onClick={() => void playQueue(playTarget.ids, playTarget.title, t.key)}
                  >
                    {t.label}
                  </Button>
                ))}
                {!playTargets.length ? (
                  <p className="muted">
                    {playTarget.audio
                      ? 'No castable speakers or Jellyfin sessions found.'
                      : 'No sessions or TVs available.'}
                  </p>
                ) : null}
              </div>
            </ScrollJumpPane>
            <div className="row jellyfin-hub__modal-actions">
              <Button onClick={() => setPlayTarget(null)}>Cancel</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
