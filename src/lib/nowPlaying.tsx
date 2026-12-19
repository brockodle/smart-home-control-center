import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { api } from './api';
import { afterPaintThenIdle, runWhenTrulyIdle } from './scheduleUi';
import { isInteractionPaused } from './interactionPriority';
import { mediaPlayerInNowPlayingPool } from './mediaPlayerSpeakers';
import type { ServicesConfig } from './types';
import type { HaMediaEntity, AudiobookShelfCandidate, NowPlayingMeta, JellyfinSession, NowPlayingSearchHit, UpNextLaunchExpectation, BingeAssumption, JellyfinCastPlaylist, OverrideEnrichmentResult, NowPlayingApi } from './nowPlayingTypes';
import {
  estimatedMediaPosition,
  BINGE_POLL_AFTER_NEAR_END_MS,
  isNearEndPlayback,
  trustedMeta,
  retainNowPlayingMeta,
  nowPlayingDurationSec,
  jellyfinSessionMatchesHaEntity,
  pickJellyfinRoomSession,
  metaFromJellyfinItem,
  metaFromHomeCinemaEntity,
  mergeJellyfinIntoEntity,
  entityFromJellyfinSession,
  haSeasonEpisode,
  hasUsableCastMeta,
  isNowPlayingCandidate,
  mediaDisplayTitle,
  mediaDeviceLabel,
  nowPlayingDeviceTier,
  readNowPlayingOverride,
  writeNowPlayingOverride,
  selectNowPlaying,
  mediaCapabilities,
  callMediaService,
  callMediaServiceSoft,
  attrText,
} from './nowPlayingDisplay';
import {
  getBrowserConnectionType,
  isNowPlayingNetworkAllowed,
} from './weatherNetworkPolicy';
import {
  getClientOnPrivateLan,
  refreshClientNetworkHint,
} from './weatherLocation';

export * from './nowPlayingTypes';
export * from './nowPlayingDisplay';

const NowPlayingContext = createContext<Omit<NowPlayingApi, 'position'> | null>(null);

/** Chrome-only fingerprint: ignore high-frequency seek ticks so silent polls don't re-render the shell. */
function mediaEntityChromeKey(e: HaMediaEntity): string {
  const a = e.attributes || {};
  const pos = Number(a.media_position);
  const posBucket =
    e.state === 'playing' && Number.isFinite(pos) ? String(Math.floor(pos / 5)) : String(a.media_position ?? '');
  return [
    e.entity_id,
    e.state,
    e.unavailable ? '1' : '0',
    e.name,
    a.media_title ?? '',
    a.media_artist ?? '',
    a.media_album_name ?? '',
    a.media_series_title ?? '',
    a.media_season ?? '',
    a.media_episode ?? '',
    a.app_name ?? '',
    a.source ?? '',
    a.media_content_id ?? '',
    a.media_duration ?? '',
    a.entity_picture ?? '',
    a.volume_level ?? '',
    a.is_volume_muted ?? '',
    posBucket,
  ].join('\0');
}

function entitiesChromeFingerprint(entities: HaMediaEntity[]): string {
  return entities.map(mediaEntityChromeKey).join('\n');
}

function jellyfinSessionsChromeFingerprint(sessions: JellyfinSession[]): string {
  return sessions
    .map((s) => {
      const item = s.NowPlayingItem;
      const ps = s.PlayState;
      const ticks = ps?.PositionTicks;
      const posBucket =
        ticks != null && Number.isFinite(ticks) ? String(Math.floor(ticks / 10_000_000 / 5)) : '';
      return [
        s.Id,
        s.DeviceName ?? '',
        s.Client ?? '',
        item?.Id ?? '',
        item?.Name ?? '',
        item?.SeriesName ?? '',
        item?.Type ?? '',
        item?.ParentIndexNumber ?? '',
        item?.IndexNumber ?? '',
        item?.PrimaryImageItemId ?? '',
        ps?.IsPaused ? '1' : '0',
        ps?.VolumeLevel ?? '',
        posBucket,
      ].join('\0');
    })
    .join('\n');
}

function castQueueFingerprint(queue: JellyfinCastPlaylist | null): string {
  if (!queue) return '';
  return [
    queue.entityId,
    String(queue.index),
    String(queue.trackCount),
    queue.albumTitle ?? '',
    queue.tracks.map((t) => t.itemId).join(','),
  ].join('\0');
}

function cfgTransportFingerprint(config: ServicesConfig): string {
  return JSON.stringify({
    mp: config.homeAssistant?.mediaPlayers ?? null,
    cast: config.homeAssistant?.castTargetEntityId ?? null,
    jf: config.jellyfin?.preferredDeviceName ?? null,
  });
}

function useNowPlayingState(): {
  npApi: Omit<NowPlayingApi, 'position'>;
  tick: number;
} {
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [entities, setEntities] = useState<HaMediaEntity[]>([]);
  const [jellyfinSessions, setJellyfinSessions] = useState<JellyfinSession[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [networkAllowed, setNetworkAllowed] = useState(() =>
    isNowPlayingNetworkAllowed({
      connectionType: getBrowserConnectionType(),
      onPrivateLan: getClientOnPrivateLan(),
    })
  );
  const [tick, setTick] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [meta, setMeta] = useState<NowPlayingMeta | null>(null);
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaEpoch, setMetaEpoch] = useState(0);
  const [launchExpectation, setLaunchExpectation] = useState<UpNextLaunchExpectation | null>(null);
  const [bingeAssumption, setBingeAssumption] = useState<BingeAssumption | null>(null);
  const [castQueueRaw, setCastQueueRaw] = useState<JellyfinCastPlaylist | null>(null);
  const stickyIdRef = useRef<string | null>(null);
  const missRef = useRef(0);
  const heldRef = useRef<HaMediaEntity | null>(null);
  const heldAtRef = useRef(0);
  const refreshGenRef = useRef(0);
  const hcLogoGenRef = useRef(0);
  const launchExpectGenRef = useRef(0);
  const metaGenRef = useRef(0);
  const overrideWasActiveRef = useRef(false);
  const [nowPlayingOverrideId, setNowPlayingOverrideIdState] = useState<string | null>(() =>
    readNowPlayingOverride()
  );
  const [userPreferredId, setUserPreferredId] = useState<string | null>(null);
  const chromeRevisionRef = useRef<number | null>(null);
  const [chromeMetaBump, setChromeMetaBump] = useState(0);
  const transportFpRef = useRef({
    cfg: '',
    entities: '',
    sessions: '',
    cast: '',
  });

  const setNowPlayingOverride = useCallback((entityId: string | null) => {
    writeNowPlayingOverride(entityId);
    setNowPlayingOverrideIdState(entityId);
    if (!entityId) overrideWasActiveRef.current = false;
    // Persist as per-user preferred device (household sync respects this).
    void api('/api/ha/now-playing/preferred-entity', {
      method: 'PUT',
      body: JSON.stringify({ entityId }),
    })
      .then(() => setUserPreferredId(entityId))
      .catch(() => {
        /* offline / unauthenticated — session pin still works */
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const syncNetwork = () => {
      if (cancelled) return;
      const allowed = isNowPlayingNetworkAllowed({
        connectionType: getBrowserConnectionType(),
        onPrivateLan: getClientOnPrivateLan(),
      });
      setNetworkAllowed(allowed);
    };
    void refreshClientNetworkHint().then(syncNetwork);
    const id = window.setInterval(() => {
      void refreshClientNetworkHint().then(syncNetwork);
    }, 15_000);
    const conn = (navigator as Navigator & {
      connection?: EventTarget & { addEventListener?: typeof window.addEventListener };
    }).connection;
    conn?.addEventListener?.('change', syncNetwork);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      conn?.removeEventListener?.('change', syncNetwork);
    };
  }, []);

  useEffect(() => {
    if (networkAllowed) return;
    // Park NP transport while remote — no dock, no HA/JF churn.
    refreshGenRef.current += 1;
    transportFpRef.current = { cfg: '', entities: '', sessions: '', cast: '' };
    setEntities([]);
    setJellyfinSessions([]);
    setCastQueueRaw(null);
    setMeta(null);
    setMetaLoading(false);
    setSheetOpen(false);
    setBingeAssumption(null);
    setLaunchExpectation(null);
    setError('');
    setLoading(false);
  }, [networkAllowed]);

  useEffect(() => {
    if (!networkAllowed) return;
    let cancelled = false;
    const cancelIdle = afterPaintThenIdle(() => {
      void api<{ revision: number; preferredEntityId: string | null }>('/api/ha/now-playing/sync')
        .then((data) => {
          if (cancelled) return;
          setUserPreferredId(data.preferredEntityId || null);
          // Server pin wins over stale sessionStorage when present.
          if (data.preferredEntityId) {
            writeNowPlayingOverride(data.preferredEntityId);
            setNowPlayingOverrideIdState(data.preferredEntityId);
          }
          chromeRevisionRef.current = data.revision;
        })
        .catch(() => {
          void api<{ entityId: string | null }>('/api/ha/now-playing/preferred-entity')
            .then((data) => {
              if (!cancelled) setUserPreferredId(data.entityId || null);
            })
            .catch(() => {
              if (!cancelled) setUserPreferredId(null);
            });
        });
    });
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [networkAllowed]);

  const refresh = useCallback(async (initial = false) => {
    if (
      !isNowPlayingNetworkAllowed({
        connectionType: getBrowserConnectionType(),
        onPrivateLan: getClientOnPrivateLan(),
      })
    ) {
      if (initial) setLoading(false);
      return;
    }
    const gen = ++refreshGenRef.current;
    if (initial) setLoading(true);
    try {
      const [config, data, sessions, cast, sync] = await Promise.all([
        api<ServicesConfig>('/api/health/config'),
        api<{ entities: HaMediaEntity[] }>('/api/ha/entities'),
        api<JellyfinSession[]>('/api/jellyfin/sessions').catch(() => [] as JellyfinSession[]),
        api<{ queue: JellyfinCastPlaylist | null }>('/api/jellyfin/cast').catch(() => ({
          queue: null as JellyfinCastPlaylist | null,
        })),
        api<{ revision: number; preferredEntityId: string | null }>('/api/ha/now-playing/sync').catch(
          () => null
        ),
      ]);
      // NP dock is interaction chrome — commit transport state immediately when it
      // actually changed. Skip identical silent-poll snapshots so AppShell / hub /
      // weather FX aren't hitching on HA/JF JSON every few seconds.
      if (gen !== refreshGenRef.current) return;
      const nextEntities = data.entities || [];
      const nextSessions = Array.isArray(sessions) ? sessions : [];
      const nextCast = cast.queue || null;
      const nextCfgFp = cfgTransportFingerprint(config);
      const nextEntFp = entitiesChromeFingerprint(nextEntities);
      const nextSessFp = jellyfinSessionsChromeFingerprint(nextSessions);
      const nextCastFp = castQueueFingerprint(nextCast);
      const fp = transportFpRef.current;
      if (nextCfgFp !== fp.cfg) {
        fp.cfg = nextCfgFp;
        setCfg(config);
      }
      if (nextEntFp !== fp.entities) {
        fp.entities = nextEntFp;
        setEntities(nextEntities);
      }
      if (nextSessFp !== fp.sessions) {
        fp.sessions = nextSessFp;
        setJellyfinSessions(nextSessions);
      }
      if (nextCastFp !== fp.cast) {
        fp.cast = nextCastFp;
        setCastQueueRaw(nextCast);
      }
      setError('');

      if (sync) {
        const prevRev = chromeRevisionRef.current;
        const pinChanged = (sync.preferredEntityId || null) !== (userPreferredId || null);
        const revChanged = prevRev != null && sync.revision !== prevRev;
        chromeRevisionRef.current = sync.revision;
        if (pinChanged) {
          setUserPreferredId(sync.preferredEntityId || null);
          // Server preferred pin wins across devices.
          writeNowPlayingOverride(sync.preferredEntityId);
          setNowPlayingOverrideIdState(sync.preferredEntityId);
        }
        if (revChanged && !initial) {
          // Correct/Identify on another client — refresh matched chrome.
          setChromeMetaBump((n) => n + 1);
        }
      }
    } catch (err) {
      if (gen !== refreshGenRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      // Always clear initial loading for this attempt; a superseded gen must not
      // leave the provider stuck in loading forever.
      if (initial) setLoading(false);
    }
  }, [userPreferredId]);

  const mediaAllowlist = cfg?.homeAssistant?.mediaPlayers?.length
    ? cfg.homeAssistant.mediaPlayers
    : null;

  useEffect(() => {
    if (!nowPlayingOverrideId) return;
    const overrideEntity = entities.find((e) => e.entity_id === nowPlayingOverrideId);
    const inPool = Boolean(
      overrideEntity &&
        mediaPlayerInNowPlayingPool(
          overrideEntity.entity_id,
          mediaAllowlist,
          overrideEntity.name || '',
          overrideEntity.attributes?.device_class
        )
    );
    // Drop pin only after the device left the pool or became unavailable — not when idle/off.
    if (!overrideEntity || overrideEntity.unavailable || overrideEntity.state === 'unavailable') {
      if (overrideWasActiveRef.current || !inPool) {
        overrideWasActiveRef.current = false;
        writeNowPlayingOverride(null);
        setNowPlayingOverrideIdState(null);
      }
      return;
    }
    if (!inPool) {
      overrideWasActiveRef.current = false;
      writeNowPlayingOverride(null);
      setNowPlayingOverrideIdState(null);
      return;
    }
    if (isNowPlayingCandidate(overrideEntity)) {
      overrideWasActiveRef.current = true;
    }
  }, [entities, mediaAllowlist, nowPlayingOverrideId]);

  const nowPlayingRaw = useMemo(() => {
    const selected = selectNowPlaying(entities, {
      preferredId: cfg?.homeAssistant?.castTargetEntityId,
      userPreferredId,
      allowlist: mediaAllowlist,
      stickyId: stickyIdRef.current,
      overrideId: nowPlayingOverrideId,
    });
    if (selected) {
      missRef.current = 0;
      stickyIdRef.current = selected.entity_id;
      heldRef.current = selected;
      heldAtRef.current = Date.now();
      return selected;
    }
    // Brief HA/cast drops are common — keep prior NP through a short gap (Up Next-style).
    // Do not hold synthetic Home Cinema rows: server already applies idle grace, and a
    // stale hold would keep NP on HC while Smart Home correctly shows Rock U / native.
    const held = heldRef.current;
    const heldAge = heldAtRef.current ? Date.now() - heldAtRef.current : Number.POSITIVE_INFINITY;
    if (
      held &&
      !held.entity_id.startsWith('home_cinema:') &&
      heldAge < 60_000
    ) {
      missRef.current += 1;
      return held;
    }
    stickyIdRef.current = null;
    heldRef.current = null;
    heldAtRef.current = 0;
    missRef.current = 0;
    return null;
  }, [
    entities,
    cfg?.homeAssistant?.castTargetEntityId,
    mediaAllowlist,
    nowPlayingOverrideId,
    userPreferredId,
  ]);

  const jellyfinSession = useMemo(() => {
    // Home Cinema is the active local source — don't let room Jellyfin replace it.
    if (nowPlayingRaw?.entity_id.startsWith('home_cinema:')) return null;
    const preferredName = cfg?.jellyfin?.preferredDeviceName;
    // Room / TV Jellyfin video always wins — HA often stays idle/on without JF metadata.
    const preferred = pickJellyfinRoomSession(jellyfinSessions, preferredName, {
      allowAnyFallback: false,
      videoOnly: true,
    });
    if (preferred) return preferred;
    // Any other JF video when HA isn't already a strong native TV/cast candidate.
    const haStrong =
      Boolean(nowPlayingRaw) &&
      isNowPlayingCandidate(nowPlayingRaw!) &&
      nowPlayingDeviceTier(nowPlayingRaw!) <= 1 &&
      !/jellyfin/i.test(
        String(
          nowPlayingRaw?.attributes?.app_name ||
            nowPlayingRaw?.attributes?.app_id ||
            nowPlayingRaw?.attributes?.source ||
            ''
        )
      );
    if (haStrong) return null;
    return pickJellyfinRoomSession(jellyfinSessions, preferredName, {
      allowAnyFallback: true,
      videoOnly: true,
    });
  }, [jellyfinSessions, cfg?.jellyfin?.preferredDeviceName, nowPlayingRaw]);

  const jellyfinItem = jellyfinSession?.NowPlayingItem || null;

  const nowPlaying = useMemo(() => {
    const preferredName = cfg?.jellyfin?.preferredDeviceName;
    const castTarget = cfg?.homeAssistant?.castTargetEntityId;
    if (nowPlayingRaw?.entity_id.startsWith('home_cinema:')) {
      return nowPlayingRaw;
    }
    if (nowPlayingRaw && jellyfinItem && jellyfinSession) {
      if (jellyfinSessionMatchesHaEntity(jellyfinSession, nowPlayingRaw, preferredName)) {
        return mergeJellyfinIntoEntity(nowPlayingRaw, jellyfinItem, jellyfinSession.PlayState);
      }
      // JF is playing elsewhere — follow the JF session, don't overlay onto the wrong HA device.
      return entityFromJellyfinSession(jellyfinSession, castTarget, preferredName);
    }
    if (nowPlayingRaw) return nowPlayingRaw;
    if (jellyfinSession && jellyfinItem) {
      return entityFromJellyfinSession(jellyfinSession, castTarget, preferredName);
    }
    return null;
  }, [
    nowPlayingRaw,
    jellyfinItem,
    jellyfinSession,
    cfg?.homeAssistant?.castTargetEntityId,
    cfg?.jellyfin?.preferredDeviceName,
  ]);

  const active = Boolean(nowPlaying);
  const caps = useMemo(() => {
    if (jellyfinItem && jellyfinSession?.Id) {
      return {
        playPause: true,
        stop: true,
        previous: true,
        next: true,
        seek: false,
        volume: true,
        mute: false,
        turnOn: false,
        turnOff: false,
      };
    }
    return mediaCapabilities(nowPlaying?.attributes);
  }, [jellyfinItem, jellyfinSession?.Id, nowPlaying?.attributes]);

  useEffect(() => {
    if (!networkAllowed) return;
    // Eager first paint of NP chrome — do not wait on idle (can be starved while
    // Smart Home / hub keep the main thread busy). Soft-defer only one frame.
    let cancelled = false;
    const id = requestAnimationFrame(() => {
      if (!cancelled) void refresh(true);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(id);
    };
  }, [networkAllowed, refresh]);

  useEffect(() => {
    if (!networkAllowed) return;
    const ms = active || jellyfinItem ? 4000 : 12000;
    let pausedSkips = 0;
    const id = setInterval(() => {
      // Weather FX / selection gates: skip most polls so rain Canvas isn't hitching
      // on HA/JF JSON. Occasional idle keepalive only.
      if (isInteractionPaused()) {
        pausedSkips += 1;
        if (pausedSkips < 5) return;
        pausedSkips = 0;
        runWhenTrulyIdle(() => {
          if (!isInteractionPaused()) return;
          void refresh(false);
        }, 2000);
        return;
      }
      pausedSkips = 0;
      void refresh(false);
    }, ms);
    return () => clearInterval(id);
  }, [networkAllowed, active, jellyfinItem, refresh]);

  useEffect(() => {
    if (!networkAllowed || !active) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [networkAllowed, active]);

  useEffect(() => {
    if (!active) setSheetOpen(false);
  }, [active]);

  useEffect(() => {
    let cancelled = false;
    void api('/api/kiosk/display-awake/apply', {
      method: 'POST',
      body: JSON.stringify({ playing: active }),
    }).catch(() => {
      /* laptop / no DISPLAY — ignore */
    });
    return () => {
      cancelled = true;
      void cancelled;
    };
  }, [active]);

  const castMetaBody = useCallback(() => {
    if (!nowPlaying) return null;
    const attrs = nowPlaying.attributes;
    const title = (attrs?.media_title || '').trim() || mediaDisplayTitle(nowPlaying);
    const series = (attrs?.media_series_title || '').trim();
    const { season, episode } = haSeasonEpisode(attrs);
    const appName =
      attrText(attrs?.app_name) ||
      attrText(attrs?.app_id) ||
      attrText(attrs?.source) ||
      null;
    const artist =
      attrText(attrs?.media_artist) || attrText(attrs?.media_album_artist) || null;
    const album = attrText(attrs?.media_album_name) || null;
    const durationSec =
      typeof attrs?.media_duration === 'number' && attrs.media_duration > 0
        ? attrs.media_duration
        : null;
    const positionSec = estimatedMediaPosition(attrs, nowPlaying.state);
    return {
      title,
      seriesTitle: series || null,
      season,
      episode,
      contentType: attrs?.media_content_type ? String(attrs.media_content_type) : null,
      appName,
      mediaContentId: attrs?.media_content_id ? String(attrs.media_content_id) : null,
      artist,
      album,
      durationSec,
      positionSec: Number.isFinite(positionSec) && positionSec >= 0 ? positionSec : null,
      deviceName: mediaDeviceLabel(nowPlaying),
      entityId: nowPlaying.entity_id,
    };
  }, [nowPlaying]);

  const refreshMeta = useCallback(async () => {
    if (jellyfinItem) {
      setMeta((prev) => {
        const next = metaFromJellyfinItem(jellyfinItem);
        if (
          prev?.source === 'jellyfin' &&
          prev.logoUrl &&
          prev.title === next.title &&
          prev.type === next.type
        ) {
          return { ...next, logoUrl: prev.logoUrl, tmdbId: prev.tmdbId };
        }
        return next;
      });
      setMetaLoading(false);
      return;
    }
    if (nowPlaying?.entity_id.startsWith('home_cinema:')) {
      const next = metaFromHomeCinemaEntity(nowPlaying);
      if (next) {
        setMeta((prev) => {
          if (
            prev?.source === 'home_cinema' &&
            prev.logoUrl &&
            prev.title === next.title &&
            prev.type === next.type &&
            !next.logoUrl
          ) {
            return { ...next, logoUrl: prev.logoUrl, tmdbId: prev.tmdbId ?? next.tmdbId };
          }
          return next;
        });
        setMetaLoading(false);
        return;
      }
    }
    const body = castMetaBody();
    if (!body || (!body.title && !body.seriesTitle && !body.mediaContentId && !body.appName)) {
      setMeta((prev) => retainNowPlayingMeta(prev, null, { entityGone: true }));
      setMetaLoading(false);
      return;
    }
    setMetaLoading(true);
    try {
      const params = new URLSearchParams();
      if (body.title) params.set('title', body.title);
      if (body.seriesTitle) params.set('seriesTitle', body.seriesTitle);
      if (body.season) params.set('season', String(body.season));
      if (body.episode) params.set('episode', String(body.episode));
      if (body.contentType) params.set('contentType', body.contentType);
      if (body.appName) params.set('appName', body.appName);
      if (body.mediaContentId) params.set('mediaContentId', body.mediaContentId);
      if (body.artist) params.set('artist', body.artist);
      if (body.album) params.set('album', body.album);
      if (body.durationSec) params.set('durationSec', String(body.durationSec));
      if (body.positionSec != null && body.positionSec >= 0) {
        params.set('positionSec', String(body.positionSec));
      }
      if (body.deviceName) params.set('deviceName', body.deviceName);
      if (body.entityId) params.set('entityId', body.entityId);
      const data = await api<NowPlayingMeta>(`/api/ha/now-playing/meta?${params.toString()}`);
      setMeta((prev) => retainNowPlayingMeta(prev, data));
    } catch {
      setMeta((prev) => retainNowPlayingMeta(prev, { matched: false, confident: false }));
    } finally {
      setMetaLoading(false);
    }
  }, [castMetaBody, jellyfinItem, nowPlaying]);

  useEffect(() => {
    if (!chromeMetaBump) return;
    void refreshMeta();
  }, [chromeMetaBump, refreshMeta]);

  useEffect(() => {
    // Jellyfin session — metadata from JF; one TMDB call for title logo only.
    if (jellyfinItem) {
      const base = metaFromJellyfinItem(jellyfinItem);
      setMeta((prev) => {
        if (
          prev?.source === 'jellyfin' &&
          prev.logoUrl &&
          prev.title === base.title &&
          prev.type === base.type
        ) {
          return { ...base, logoUrl: prev.logoUrl, tmdbId: prev.tmdbId };
        }
        return base;
      });
      setMetaLoading(false);

      let cancelled = false;
      const params = new URLSearchParams();
      if (base.title) params.set('title', base.title);
      if (base.type) params.set('type', base.type);
      // Movie ProviderIds.Tmdb is the movie id; episode Tmdb ids are episode-level — skip.
      if (base.type === 'movie' && jellyfinItem.ProviderIds) {
        const tid =
          jellyfinItem.ProviderIds.Tmdb ||
          jellyfinItem.ProviderIds.tmdb ||
          jellyfinItem.ProviderIds.TMDB;
        if (tid && /^\d+$/.test(tid)) params.set('tmdbId', tid);
      }
      void api<{ logoUrl: string | null; tmdbId?: number }>(
        `/api/ha/now-playing/meta/logo?${params.toString()}`
      )
        .then((r) => {
          if (cancelled || !r?.logoUrl) return;
          setMeta((prev) =>
            prev?.source === 'jellyfin' && prev.title === base.title
              ? { ...prev, logoUrl: r.logoUrl, tmdbId: r.tmdbId ?? prev.tmdbId }
              : prev
          );
        })
        .catch(() => {
          /* keep text title */
        });
      return () => {
        cancelled = true;
      };
    }

    // Home Cinema — catalog meta from home_cinema_server; fill logo via TMDB if missing.
    if (nowPlayingRaw?.entity_id.startsWith('home_cinema:')) {
      const base = metaFromHomeCinemaEntity(nowPlayingRaw);
      if (base) {
        setMeta((prev) => {
          if (
            prev?.source === 'home_cinema' &&
            prev.logoUrl &&
            prev.title === base.title &&
            prev.type === base.type &&
            !base.logoUrl
          ) {
            return { ...base, logoUrl: prev.logoUrl, tmdbId: prev.tmdbId ?? base.tmdbId };
          }
          return base;
        });
        setMetaLoading(false);

        if (base.logoUrl || base.type === 'game') return;

        let cancelled = false;
        const logoGen = ++hcLogoGenRef.current;
        const params = new URLSearchParams();
        if (base.title) params.set('title', base.title);
        if (base.type) params.set('type', base.type);
        if (base.type === 'movie' && base.tmdbId) params.set('tmdbId', String(base.tmdbId));
        void api<{ logoUrl: string | null; tmdbId?: number }>(
          `/api/ha/now-playing/meta/logo?${params.toString()}`
        )
          .then((r) => {
            if (cancelled || logoGen !== hcLogoGenRef.current || !r?.logoUrl) return;
            setMeta((prev) =>
              prev?.source === 'home_cinema' && prev.title === base.title
                ? { ...prev, logoUrl: r.logoUrl, tmdbId: r.tmdbId ?? prev.tmdbId }
                : prev
            );
          })
          .catch(() => {
            /* keep catalog art */
          });
        return () => {
          cancelled = true;
        };
      }
    }

    if (!nowPlayingRaw) {
      setMeta((prev) => retainNowPlayingMeta(prev, null, { entityGone: true }));
      setMetaLoading(false);
      return;
    }

    const attrs = nowPlayingRaw.attributes;
    const rawTitle = (attrs?.media_title || '').trim();
    const series = (attrs?.media_series_title || '').trim();
    const appName =
      attrText(attrs?.app_name) || attrText(attrs?.app_id) || attrText(attrs?.source);
    // Don't send "YouTube" / "Hulu" placeholders as a search title — still fetch
    // so a Correct/Identify override on this app session can resolve.
    const title = hasUsableCastMeta(attrs) ? rawTitle || mediaDisplayTitle(nowPlayingRaw) : '';
    if (!title && !series && !attrs?.media_content_id && !appName) {
      setMeta((prev) => retainNowPlayingMeta(prev, null, { entityGone: true }));
      setMetaLoading(false);
      return;
    }

    let cancelled = false;
    const gen = ++metaGenRef.current;
    // Keep the last YouTube match on screen while we refetch (placeholder title
    // flicker / duration ticks). Clearing here is what blanked the thumb.
    setMetaLoading(true);
    const params = new URLSearchParams();
    if (title) params.set('title', title);
    if (series) params.set('seriesTitle', series);
    const { season, episode } = haSeasonEpisode(attrs);
    if (season) params.set('season', String(season));
    if (episode) params.set('episode', String(episode));
    if (attrs?.media_content_type) params.set('contentType', String(attrs.media_content_type));
    if (appName) params.set('appName', appName);
    if (attrs?.media_content_id) params.set('mediaContentId', String(attrs.media_content_id));
    const artist = attrText(attrs?.media_artist) || attrText(attrs?.media_album_artist);
    if (artist) params.set('artist', artist);
    const album = attrText(attrs?.media_album_name);
    if (album) params.set('album', album);
    if (typeof attrs?.media_duration === 'number' && attrs.media_duration > 0) {
      params.set('durationSec', String(attrs.media_duration));
    }
    const livePos = estimatedMediaPosition(attrs, nowPlayingRaw.state);
    if (Number.isFinite(livePos) && livePos >= 0) {
      params.set('positionSec', String(livePos));
    }
    const deviceName = mediaDeviceLabel(nowPlayingRaw);
    if (deviceName) params.set('deviceName', deviceName);
    if (nowPlayingRaw.entity_id) params.set('entityId', nowPlayingRaw.entity_id);

    void api<NowPlayingMeta>(`/api/ha/now-playing/meta?${params.toString()}`)
      .then((data) => {
        if (cancelled || gen !== metaGenRef.current) return;
        setMeta((prev) => retainNowPlayingMeta(prev, data));
      })
      .catch(() => {
        if (cancelled || gen !== metaGenRef.current) return;
        setMeta((prev) => retainNowPlayingMeta(prev, { matched: false, confident: false }));
      })
      .finally(() => {
        if (!cancelled && gen === metaGenRef.current) setMetaLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    nowPlayingRaw?.entity_id,
    nowPlayingRaw?.attributes?.media_title,
    nowPlayingRaw?.attributes?.media_series_title,
    nowPlayingRaw?.attributes?.media_album_name,
    nowPlayingRaw?.attributes?.media_artist,
    nowPlayingRaw?.attributes?.media_album_artist,
    nowPlayingRaw?.attributes?.media_content_id,
    nowPlayingRaw?.attributes?.media_season,
    nowPlayingRaw?.attributes?.media_episode,
    nowPlayingRaw?.attributes?.media_episode_title,
    nowPlayingRaw?.attributes?.media_content_type,
    nowPlayingRaw?.attributes?.app_name,
    nowPlayingRaw?.attributes?.hc_overview,
    nowPlayingRaw?.attributes?.hc_tmdb_id,
    nowPlayingRaw?.attributes?.hc_logo_url,
    nowPlayingRaw?.attributes?.hc_poster_url,
    nowPlayingRaw?.attributes?.hc_episode_still_url,
    nowPlayingRaw?.name,
    jellyfinItem?.Id,
    jellyfinItem?.Name,
    jellyfinItem?.SeriesName,
    jellyfinItem?.ParentIndexNumber,
    jellyfinItem?.IndexNumber,
    jellyfinItem?.PrimaryImageItemId,
    metaEpoch,
  ]);

  const dismissEnrichment = useCallback(async () => {
    const body = castMetaBody();
    const canDismiss =
      meta?.type &&
      ((meta.type === 'tv' || meta.type === 'movie') && meta.tmdbId
        ? true
        : meta.type === 'youtube' && meta.youtubeVideoId
          ? true
          : meta.type === 'audiobook' && (meta.openLibraryKey || meta.audibleAsin || meta.absItemId)
            ? true
            : meta.type === 'music' && meta.musicBrainzId
              ? true
              : false);
    if (!body || !canDismiss) {
      setMeta({ matched: false, confident: false });
      return;
    }
    setMeta(null);
    setMetaLoading(true);
    try {
      const data = await api<{ meta: NowPlayingMeta }>('/api/ha/now-playing/meta/dismiss', {
        method: 'POST',
        body: JSON.stringify({
          ...body,
          tmdbId: meta.tmdbId,
          youtubeVideoId: meta.youtubeVideoId,
          openLibraryKey: meta.openLibraryKey,
          audibleAsin: meta.audibleAsin,
          absItemId: meta.absItemId,
          musicBrainzId: meta.musicBrainzId,
          type: meta.type,
          matchTitle: meta.title,
        }),
      });
      const next = data.meta;
      setMeta(next?.matched && next.confident !== false ? next : { matched: false, confident: false, correction: next?.correction });
    } catch {
      setMeta({ matched: false, confident: false });
    } finally {
      setMetaLoading(false);
      setMetaEpoch((n) => n + 1);
    }
  }, [castMetaBody, meta]);

  const overrideEnrichment = useCallback(
    async (
      hit: {
      tmdbId?: number;
      youtubeVideoId?: string;
      openLibraryKey?: string;
      audibleAsin?: string;
        absItemId?: string;
      musicBrainzId?: string;
        type: 'tv' | 'movie' | 'youtube' | 'audiobook' | 'music' | 'game';
      title?: string;
      posterUrl?: string | null;
        subtitle?: string | null;
      season?: number | null;
      episode?: number | null;
      },
      opts?: { confirmShelf?: boolean; skipShelfMatch?: boolean }
    ): Promise<OverrideEnrichmentResult> => {
      const body = castMetaBody();
      if (!body) return {};
      setMetaLoading(true);
      try {
        const data = await api<{
          meta?: NowPlayingMeta;
          needsConfirm?: boolean;
          shelfCandidate?: AudiobookShelfCandidate;
        }>('/api/ha/now-playing/meta/override', {
          method: 'POST',
          body: JSON.stringify({
            ...body,
            tmdbId: hit.tmdbId,
            youtubeVideoId: hit.youtubeVideoId,
            openLibraryKey: hit.openLibraryKey,
            audibleAsin: hit.audibleAsin,
            absItemId: hit.absItemId,
            musicBrainzId: hit.musicBrainzId,
            type: hit.type,
            matchTitle: hit.title,
            pickAuthor: hit.subtitle || undefined,
            posterUrl: hit.posterUrl || undefined,
            season: hit.season && hit.season > 0 ? hit.season : undefined,
            episode: hit.episode && hit.episode > 0 ? hit.episode : undefined,
            confirmShelf: opts?.confirmShelf === true,
            skipShelfMatch: opts?.skipShelfMatch === true,
          }),
        });
        if (data.needsConfirm && data.shelfCandidate) {
          return { needsConfirm: true, shelfCandidate: data.shelfCandidate };
        }
        const next = data.meta;
        const merged =
          next?.matched && next.confident !== false
            ? {
                ...next,
                posterUrl: next.posterUrl || hit.posterUrl || null,
                backdropUrl: next.backdropUrl || next.posterUrl || hit.posterUrl || null,
              }
            : { matched: false, confident: false, correction: next?.correction };
        setMeta(merged);
        return { meta: merged };
      } catch {
        setMeta({ matched: false, confident: false });
        return {};
      } finally {
        setMetaLoading(false);
        setMetaEpoch((n) => n + 1);
      }
    },
    [castMetaBody]
  );

  const setEpisodeEnrichment = useCallback(
    async (input: { tmdbId: number; title?: string; season: number; episode: number }) => {
      const body = castMetaBody();
      if (!body) return;
      setMetaLoading(true);
      try {
        const data = await api<{ meta: NowPlayingMeta }>('/api/ha/now-playing/meta/episode', {
          method: 'POST',
          body: JSON.stringify({
            ...body,
            tmdbId: input.tmdbId,
            type: 'tv',
            matchTitle: input.title,
            season: input.season,
            episode: input.episode,
          }),
        });
        const next = data.meta;
        setMeta(next?.matched && next.confident !== false ? next : { matched: false, confident: false, correction: next?.correction });
      } catch {
        /* keep prior meta */
      } finally {
        setMetaLoading(false);
        setMetaEpoch((n) => n + 1);
      }
    },
    [castMetaBody]
  );

  const resetEnrichment = useCallback(async () => {
    const body = castMetaBody();
    if (!body) return;
    setMeta(null);
    setMetaLoading(true);
    try {
      const data = await api<{ meta: NowPlayingMeta }>('/api/ha/now-playing/meta/reset', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const next = data.meta;
      setMeta(next?.matched && next.confident !== false ? next : { matched: false, confident: false, correction: next?.correction });
    } catch {
      setMeta({ matched: false, confident: false });
    } finally {
      setMetaLoading(false);
      setMetaEpoch((n) => n + 1);
    }
  }, [castMetaBody]);

  const searchEnrichment = useCallback(
    async (query: string, opts?: { mode?: 'default' | 'episode' }) => {
      const body = castMetaBody();
      const params = new URLSearchParams({ q: query });
      if (body?.appName) params.set('appName', body.appName);
      if (body?.contentType) params.set('contentType', body.contentType);
      if (body?.mediaContentId) params.set('mediaContentId', body.mediaContentId);
      if (body?.title) params.set('title', body.title);
      if (body?.artist) params.set('artist', body.artist);
      if (body?.album) params.set('album', body.album);
      if (body?.durationSec) params.set('durationSec', String(body.durationSec));
      if (body?.deviceName) params.set('deviceName', body.deviceName);
      if (opts?.mode === 'episode') params.set('mode', 'episode');
      const data = await api<{ results: NowPlayingSearchHit[]; error?: string }>(
        `/api/ha/now-playing/meta/search?${params.toString()}`
      );
      return { results: data.results || [], error: data.error };
    },
    [castMetaBody]
  );

  // After an Up Next TV launch, offer to bind unknown cast media to that title.
  useEffect(() => {
    if (!active || !nowPlaying || jellyfinItem) {
      setLaunchExpectation(null);
      return;
    }
    const enrich = trustedMeta(meta);
    // Only prompt when enrichment is missing / not confident.
    if (
      enrich?.tmdbId ||
      enrich?.youtubeVideoId ||
      enrich?.openLibraryKey ||
      enrich?.audibleAsin
    ) {
      setLaunchExpectation(null);
      return;
    }
    let cancelled = false;
    const gen = ++launchExpectGenRef.current;
    const params = new URLSearchParams({
      entityId: nowPlaying.entity_id,
    });
    const app = nowPlaying.attributes?.app_name || nowPlaying.attributes?.app_id;
    if (app) params.set('appName', String(app));
    const title =
      (nowPlaying.attributes?.media_title || '').trim() || mediaDisplayTitle(nowPlaying);
    if (title) params.set('title', title);
    const series = (nowPlaying.attributes?.media_series_title || '').trim();
    if (series) params.set('seriesTitle', series);
    const contentType = nowPlaying.attributes?.media_content_type;
    if (contentType) params.set('contentType', String(contentType));
    if (nowPlaying.state) params.set('state', nowPlaying.state);
    void api<{
      expectation: UpNextLaunchExpectation | null;
      autoApplied?: boolean;
      meta?: NowPlayingMeta;
    }>(`/api/up-next/launch-expectation?${params}`)
      .then((data) => {
        if (cancelled || gen !== launchExpectGenRef.current) return;
        if (data.autoApplied && data.meta?.matched && data.meta.confident !== false) {
          setMeta(data.meta);
          setMetaEpoch((n) => n + 1);
          setLaunchExpectation(null);
          return;
        }
        setLaunchExpectation(data.expectation || null);
      })
      .catch(() => {
        if (!cancelled && gen === launchExpectGenRef.current) setLaunchExpectation(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    nowPlaying?.entity_id,
    nowPlaying?.state,
    nowPlaying?.attributes?.app_name,
    nowPlaying?.attributes?.app_id,
    nowPlaying?.attributes?.media_title,
    nowPlaying?.attributes?.media_series_title,
    jellyfinItem,
    meta?.matched,
    meta?.confident,
    meta?.tmdbId,
    metaEpoch,
  ]);

  const confirmLaunchExpectation = useCallback(async () => {
    const body = castMetaBody();
    if (!body || !nowPlaying) return;
    setMetaLoading(true);
    try {
      const data = await api<{ meta: NowPlayingMeta }>('/api/up-next/launch-expectation/confirm', {
        method: 'POST',
        body: JSON.stringify({
          ...body,
          entityId: nowPlaying.entity_id,
          appName: body.appName,
        }),
      });
      const next = data.meta;
      setMeta(
        next?.matched && next.confident !== false
          ? next
          : { matched: false, confident: false, correction: next?.correction }
      );
      setLaunchExpectation(null);
    } catch {
      /* keep prior */
    } finally {
      setMetaLoading(false);
      setMetaEpoch((n) => n + 1);
    }
  }, [castMetaBody, nowPlaying]);

  const dismissLaunchExpectation = useCallback(async () => {
    try {
      await api('/api/up-next/launch-expectation/dismiss', { method: 'POST', body: '{}' });
    } catch {
      /* ignore */
    }
    setLaunchExpectation(null);
  }, []);

  const nowPlayingRef = useRef(nowPlaying);
  nowPlayingRef.current = nowPlaying;
  const bingeAssumptionRef = useRef(bingeAssumption);
  bingeAssumptionRef.current = bingeAssumption;
  const nearEndWatchRef = useRef(0);

  // Arm near-end watch from the 1s position tick (no network).
  useEffect(() => {
    if (!active || !nowPlaying) return;
    const dur = nowPlayingDurationSec(nowPlaying.attributes, meta);
    const pos = estimatedMediaPosition(nowPlaying.attributes, nowPlaying.state);
    if (isNearEndPlayback(pos, dur)) nearEndWatchRef.current = Date.now();
  }, [active, nowPlaying, tick, meta]);

  // Binge-assumption: poll while NP is active, after a miss, or while a banner is showing.
  useEffect(() => {
    let cancelled = false;
    const pullIfNeeded = () => {
      const np = nowPlayingRef.current;
      const dur = nowPlayingDurationSec(np?.attributes, meta);
      const pos = np ? estimatedMediaPosition(np.attributes, np.state) : 0;
      const nearEnd = np ? isNearEndPlayback(pos, dur) : false;
      if (nearEnd) nearEndWatchRef.current = Date.now();
      const recentlyNearEnd =
        nearEndWatchRef.current > 0 &&
        Date.now() - nearEndWatchRef.current < BINGE_POLL_AFTER_NEAR_END_MS;
      const shouldPoll =
        Boolean(np) ||
        nearEnd ||
        recentlyNearEnd ||
        Boolean(bingeAssumptionRef.current);
      if (!shouldPoll) return;

      void api<{ assumption: BingeAssumption | null }>('/api/up-next/binge-assumption')
        .then((data) => {
          if (cancelled) return;
          const a = data.assumption;
          if (a && np && a.entityId && a.entityId !== np.entity_id) {
            setBingeAssumption(null);
            return;
          }
          setBingeAssumption(a || null);
        })
        .catch(() => {
          /* keep prior banner */
        });
    };

    pullIfNeeded();
    const id = window.setInterval(() => {
      if (isInteractionPaused()) {
        runWhenTrulyIdle(() => pullIfNeeded(), 1500);
        return;
      }
      pullIfNeeded();
    }, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [active, nowPlaying?.entity_id, metaEpoch, meta]);

  const confirmBingeAssumption = useCallback(async () => {
    setMetaLoading(true);
    try {
      const data = await api<{ meta?: NowPlayingMeta; ok?: boolean }>(
        '/api/up-next/binge-assumption/confirm',
        { method: 'POST', body: '{}' }
      );
      const next = data.meta;
      if (next) {
        setMeta((prev) => retainNowPlayingMeta(prev, next));
      }
    } catch {
      /* keep prior */
    } finally {
    setBingeAssumption(null);
      setMetaLoading(false);
      setMetaEpoch((n) => n + 1);
    }
  }, []);

  const dismissBingeAssumption = useCallback(async () => {
    try {
      await api('/api/up-next/binge-assumption/dismiss', { method: 'POST', body: '{}' });
    } catch {
      /* ignore */
    }
    // Keep local null; do not bump metaEpoch — that was re-triggering an immediate re-poll.
    setBingeAssumption(null);
  }, []);

  const duration = nowPlayingDurationSec(nowPlaying?.attributes, meta);

  const castPlaylist = useMemo(() => {
    if (!castQueueRaw || !nowPlaying) return null;
    if (castQueueRaw.entityId !== nowPlaying.entity_id) return null;
    if (!Array.isArray(castQueueRaw.tracks) || castQueueRaw.tracks.length < 2) return null;
    return castQueueRaw;
  }, [castQueueRaw, nowPlaying]);

  const skipCastTrack = useCallback(
    async (index: number) => {
      try {
        const data = await api<{ queue: JellyfinCastPlaylist | null }>('/api/jellyfin/cast/skip', {
          method: 'POST',
          body: JSON.stringify({ index }),
        });
        setCastQueueRaw(data.queue || null);
      } catch {
        /* keep prior queue */
      }
      await refresh(false);
    },
    [refresh]
  );

  const call = useCallback(
    async (service: string, extra: Record<string, unknown> = {}) => {
      // Prefer Jellyfin session transport when Rivendell is playing from JF.
      if (jellyfinSession?.Id && jellyfinItem) {
        const playstate: Record<string, string> = {
          media_play_pause: 'PlayPause',
          media_play: 'Unpause',
          media_pause: 'Pause',
          media_stop: 'Stop',
          media_next_track: 'NextTrack',
          media_previous_track: 'PreviousTrack',
        };
        const cmd = playstate[service];
        if (cmd) {
          await api(
            `/api/jellyfin/sessions/${encodeURIComponent(jellyfinSession.Id)}/Playing/${cmd}`,
            { method: 'POST' }
          );
          if (service === 'media_stop') {
            // Also drop any HA cast session / hub queue so NP clears.
            if (nowPlaying) {
              const entityCaps = mediaCapabilities(nowPlaying.attributes);
              if (entityCaps.turnOff || !entityCaps.stop) {
                await callMediaServiceSoft('turn_off', { entity_id: nowPlaying.entity_id });
              }
            }
            await Promise.all([
              api('/api/jellyfin/cast/stop', { method: 'POST' }).catch(() => null),
              api('/api/audiobookshelf/cast/stop', { method: 'POST' }).catch(() => null),
            ]);
            setCastQueueRaw(null);
            setSheetOpen(false);
          }
          await refresh(false);
          return;
        }
        if (service === 'volume_set' && typeof extra.volume_level === 'number') {
          await api(`/api/jellyfin/sessions/${encodeURIComponent(jellyfinSession.Id)}/volume`, {
            method: 'POST',
            body: JSON.stringify({
              volume: Math.round(Math.max(0, Math.min(1, Number(extra.volume_level))) * 100),
            }),
          });
          await refresh(false);
          return;
        }
      }
      if (!nowPlaying) return;
      if (castPlaylist && service === 'media_next_track') {
        const next = castPlaylist.index + 1;
        if (next < castPlaylist.tracks.length) {
          await skipCastTrack(next);
          return;
        }
      }
      if (castPlaylist && service === 'media_previous_track') {
        const prev = castPlaylist.index - 1;
        if (prev >= 0) {
          await skipCastTrack(prev);
          return;
        }
      }
      if (service === 'media_stop') {
        // Stop + disconnect: Chromecast / Default Media Receiver often advertise STOP
        // but HA still 500s media_stop. turn_off idles the player and drops the cast.
        const entityCaps = mediaCapabilities(nowPlaying.attributes);
        const offOk = await callMediaServiceSoft('turn_off', {
          entity_id: nowPlaying.entity_id,
        });
        if (!offOk && entityCaps.stop) {
          await callMediaServiceSoft('media_stop', {
            entity_id: nowPlaying.entity_id,
            ...extra,
          });
        }
        await Promise.all([
          api('/api/jellyfin/cast/stop', { method: 'POST' }).catch(() => null),
          api('/api/audiobookshelf/cast/stop', { method: 'POST' }).catch(() => null),
        ]);
        setCastQueueRaw(null);
        setSheetOpen(false);
        await refresh(false);
        return;
      }
      await callMediaService(service, { entity_id: nowPlaying.entity_id, ...extra });
      await refresh(false);
    },
    [jellyfinSession?.Id, jellyfinItem, nowPlaying, castPlaylist, skipCastTrack, refresh]
  );

  // Must not be named `api` — that shadows `import { api }` and breaks every
  // fetch in this hook (refresh, preferred-entity, meta) with "api is not a function".
  const npApi = useMemo<Omit<NowPlayingApi, 'position'>>(
    () => ({
    loading,
    error,
    networkAllowed,
    cfg,
    nowPlaying,
    nowPlayingOverrideId,
    setNowPlayingOverride,
    active: networkAllowed && active,
    caps,
    duration,
    meta,
    metaLoading,
    castPlaylist,
    skipCastTrack,
    sheetOpen: networkAllowed && sheetOpen,
    setSheetOpen,
    refresh,
    refreshMeta,
    dismissEnrichment,
    overrideEnrichment,
    setEpisodeEnrichment,
    resetEnrichment,
    searchEnrichment,
    launchExpectation,
    confirmLaunchExpectation,
    dismissLaunchExpectation,
    bingeAssumption,
    confirmBingeAssumption,
    dismissBingeAssumption,
    call,
    jellyfinSessions,
    }),
    [
      loading,
      error,
      networkAllowed,
      cfg,
      nowPlaying,
      nowPlayingOverrideId,
      setNowPlayingOverride,
      active,
      caps,
      duration,
      meta,
      metaLoading,
      castPlaylist,
      skipCastTrack,
      sheetOpen,
      refresh,
      refreshMeta,
      dismissEnrichment,
      overrideEnrichment,
      setEpisodeEnrichment,
      resetEnrichment,
      searchEnrichment,
      launchExpectation,
      confirmLaunchExpectation,
      dismissLaunchExpectation,
      bingeAssumption,
      confirmBingeAssumption,
      dismissBingeAssumption,
      call,
      jellyfinSessions,
    ]
  );

  return { npApi, tick };
}

const NowPlayingTickContext = createContext(0);

export function NowPlayingProvider({ children }: { children: ReactNode }) {
  const { npApi, tick } = useNowPlayingState();
  return (
    <NowPlayingContext.Provider value={npApi}>
      <NowPlayingTickContext.Provider value={tick}>{children}</NowPlayingTickContext.Provider>
    </NowPlayingContext.Provider>
  );
}

/** Hub / shell: no 1s seek-clock subscription (avoids re-rendering the whole app). */
export function useNowPlayingShell(): NowPlayingApi {
  const api = useContext(NowPlayingContext);
  if (!api) {
    throw new Error('useNowPlayingShell must be used within NowPlayingProvider');
  }
  const position = api.nowPlaying
    ? estimatedMediaPosition(api.nowPlaying.attributes, api.nowPlaying.state)
    : 0;
  return useMemo(() => ({ ...api, position }), [api, position, api.nowPlaying]);
}

/** Full NP API including live seek clock (sheet / page / transport). */
export function useNowPlaying(): NowPlayingApi {
  const api = useContext(NowPlayingContext);
  const tick = useContext(NowPlayingTickContext);
  if (!api) {
    throw new Error('useNowPlaying must be used within NowPlayingProvider');
  }
  const position = useMemo(() => {
    void tick;
    return api.nowPlaying
      ? estimatedMediaPosition(api.nowPlaying.attributes, api.nowPlaying.state)
      : 0;
  }, [api.nowPlaying, tick]);
  return useMemo(() => ({ ...api, position }), [api, position]);
}
