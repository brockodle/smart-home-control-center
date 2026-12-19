import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import RelaxWizard from '../components/RelaxWizard';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Reveal from '../components/Reveal';
import HomeTodayModule from '../components/HomeTodayModule';
import NowPlayingTitle from '../components/NowPlayingTitle';
import { nowPlayingArtUrl, nowPlayingHeadline } from '../components/NowPlayingControls';
import { api } from '../lib/api';
import ResponsiveImg from '../components/ResponsiveImg';
import { appPath } from '../lib/trailingSlash';
import { afterPaintThenIdle, useMountAfterInteraction, usePageEnterGate } from '../lib/interactionPriority';
import {
  entityPictureUrl,
  formatMediaTime,
  isMediaPlayingUi,
  mediaArtCacheKey,
  mediaDeviceLabel,
  mediaDisplayTitle,
  useNowPlayingShell,
} from '../lib/nowPlaying';
import type { ModuleFlags, ServicesConfig } from '../lib/types';
import { emptyModules } from '../lib/modules';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';

type ServiceHealth = { ok: boolean; configured: boolean; error?: string; hint?: string; status?: number };
type Health = {
  maintenance?: {
    active: boolean;
    label: string;
    kind: string;
    expectedUpAt: string;
  } | null;
  services: Record<string, ServiceHealth>;
};
type CastSession = { session?: { title?: string; subtitle?: string } | null };
type CinemaFeedItem = {
  Type?: string;
  Name?: string;
  SeriesName?: string | null;
  ParentIndexNumber?: number | null;
  IndexNumber?: number | null;
  Album?: string | null;
  AlbumArtist?: string | null;
  RunTimeTicks?: number | null;
};
type CinemaNowPlaying = {
  entity?: {
    state?: string;
    attributes?: {
      media_title?: string;
      media_series_title?: string;
      media_season?: number;
      media_episode?: number;
      media_episode_title?: string;
      media_position?: number;
      media_duration?: number;
      hc_last_title?: string;
      hc_ending?: boolean;
      hc_remaining_sec?: number;
    };
  } | null;
  feed?: {
    state?: string;
    remainingSec?: number | null;
    PlayState?: { IsPaused?: boolean; PositionTicks?: number | null };
    NowPlayingItem?: CinemaFeedItem | null;
  } | null;
};
type QuickAction = ServicesConfig['quickActions'][number];

type FeatureTile = {
  id: string;
  title: string;
  theme: 'smart' | 'photos' | 'media' | 'network' | 'cinema' | 'tv' | 'now-playing' | 'health';
  healthKey?: string;
  route?: string | null;
  external?: boolean;
  icon: ReactNode;
};

function cinemaHeadline(item: CinemaFeedItem | null | undefined, fallback?: string): string {
  if (!item) return fallback || '';
  const type = (item.Type || '').toLowerCase();
  if (type === 'episode') return item.SeriesName || item.Name || fallback || '';
  if (type === 'audio') return item.Name || fallback || '';
  return item.Name || item.SeriesName || fallback || '';
}

function HubGlyph({
  name,
  className,
  size = 80,
  fetchPriority,
}: {
  name: string;
  className: string;
  size?: number;
  fetchPriority?: 'high' | 'low' | 'auto';
}) {
  return (
    <ResponsiveImg
      hubIcon={name}
      className={`hub-tile__glyph ${className}`}
      width={size}
      height={size}
      alt=""
      aria-hidden
      loading="eager"
      decoding="async"
      fetchPriority={fetchPriority}
    />
  );
}

function IconSmart({ size = 80 }: { size?: number }) {
  return (
    <HubGlyph name="smart-home" className="hub-tile__smart-icon" size={size} fetchPriority="high" />
  );
}

function IconPhotos({ size = 80 }: { size?: number }) {
  return <HubGlyph name="photos" className="hub-tile__photos-icon" size={size} />;
}

function IconMedia({ size = 80 }: { size?: number }) {
  return <HubGlyph name="media" className="hub-tile__media-icon" size={size} />;
}

function IconSettings({ size = 80 }: { size?: number }) {
  return <HubGlyph name="wifi" className="hub-tile__wifi-icon" size={size} />;
}

function IconCinema({ size = 80 }: { size?: number }) {
  return <HubGlyph name="home-cinema" className="hub-tile__cinema-icon" size={size} />;
}

function IconTv({ size = 80 }: { size?: number }) {
  return <HubGlyph name="rivendell" className="hub-tile__tv-icon" size={size} />;
}

function IconNowPlaying({ size = 40 }: { size?: number }) {
  return (
    <svg className="hub-tile__glyph" width={size} height={size} viewBox="0 0 48 48" aria-hidden>
      <circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" strokeWidth="2.4" />
      <path d="M21 17v14l12-7-12-7Z" fill="currentColor" />
    </svg>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobile = useMediaQuery(MOBILE_MQ);
  const { active: haNowPlaying, nowPlaying, meta, networkAllowed } = useNowPlayingShell();
  /* Kiosk + mobile use the persistent bottom peek — skip the redundant hub strip. */
  /** Preferred video tile follows NP priority when a session is active. */
  const mediaStatusActive = Boolean(networkAllowed && haNowPlaying && nowPlaying);
  const mediaStatusTitle = mediaStatusActive && nowPlaying ? mediaDeviceLabel(nowPlaying) : null;
  const mediaStatusLine =
    mediaStatusActive && nowPlaying
      ? `${
          isMediaPlayingUi(nowPlaying.state)
            ? nowPlaying.state === 'paused'
              ? 'Paused'
              : 'Playing'
            : nowPlaying.state
        } · ${nowPlayingHeadline(nowPlaying, meta) || mediaDisplayTitle(nowPlaying) || 'Session'}`
      : null;
  const [health, setHealth] = useState<Health | null>(null);
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [cast, setCast] = useState<CastSession['session']>(null);
  const [cinemaNp, setCinemaNp] = useState<CinemaNowPlaying | null>(null);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [confirmDeco, setConfirmDeco] = useState(false);
  const [relaxOpen, setRelaxOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const gridReadyRef = useRef(false);
  const [npLateAppear, setNpLateAppear] = useState(false);

  const cinemaItem = cinemaNp?.feed?.NowPlayingItem;
  const cinemaState = (cinemaNp?.feed?.state || cinemaNp?.entity?.state || '').toLowerCase();
  const cinemaLive = cinemaState === 'playing' || cinemaState === 'paused' || cinemaState === 'ending';
  const showHubNpTile = Boolean(
    networkAllowed && ((haNowPlaying && nowPlaying) || cinemaLive) && !isKiosk && !isMobile
  );
  const hubNpArt = showHubNpTile && nowPlaying ? nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl) : null;

  const refresh = async () => {
    try {
      /* Config first so tiles can hide modules that are not in env. */
      const c = await api<ServicesConfig>('/api/health/config');
      const cinemaOn = Boolean(c.modules?.cinema);
      const cinemaNowPromise = networkAllowed && cinemaOn
        ? api<CinemaNowPlaying>('/api/cinema/now-playing').catch(() => ({
            entity: null,
            feed: null,
          }))
        : Promise.resolve({ entity: null, feed: null } as CinemaNowPlaying);
      const [cinema, cinemaNow] = await Promise.all([
        cinemaOn
          ? api<CastSession>('/api/cinema/cast/session').catch(() => ({ session: null }))
          : Promise.resolve({ session: null } as CastSession),
        cinemaNowPromise,
      ]);
      setCfg(c);
      setCast(cinema.session ?? null);
      setCinemaNp(networkAllowed ? cinemaNow : { entity: null, feed: null });
      setError('');
      void api<Health>('/api/health')
        .then((h) => setHealth(h))
        .catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const pageReady = usePageEnterGate();
  useMountAfterInteraction(() => {
    void refresh();
  });
  useEffect(() => {
    if (!pageReady) return;
    const id = setInterval(() => refresh(), 10000);
    return () => clearInterval(id);
  }, [pageReady, networkAllowed]);

  useEffect(() => {
    if (networkAllowed) return;
    setCinemaNp({ entity: null, feed: null });
  }, [networkAllowed]);

  useEffect(() => {
    if (!showHubNpTile) {
      setNpLateAppear(false);
      return;
    }
    if (!gridReadyRef.current) {
      gridReadyRef.current = true;
      return;
    }
    return afterPaintThenIdle(() => {
      setNpLateAppear(true);
    });
  }, [showHubNpTile]);

  const actionsByParent = useMemo(() => {
    const map = new Map<string, QuickAction[]>();
    for (const action of cfg?.quickActions || []) {
      if (action.type === 'deco_reboot' && !cfg?.modules?.deco) continue;
      const parent = action.parent || '';
      if (!parent) continue;
      const list = map.get(parent) || [];
      list.push(action);
      map.set(parent, list);
    }
    return map;
  }, [cfg?.quickActions]);

  const modules: ModuleFlags = cfg?.modules || emptyModules;
  const modulesReady = Boolean(cfg?.modules);

  const featureTiles = useMemo((): FeatureTile[] => {
    const tiles: FeatureTile[] = [];
    if (!modulesReady) return tiles;
    if (modules.homeAssistant) {
      tiles.push({
        id: 'smart',
        title: 'Smart Home',
        theme: 'smart',
        healthKey: 'homeAssistant',
        route: '/smart/controls/',
        icon: <IconSmart />,
      });
    }
    if (modules.immich) {
      tiles.push({
        id: 'photos',
        title: 'Photos',
        theme: 'photos',
        healthKey: 'immich',
        route: '/photos/',
        icon: <IconPhotos />,
      });
    }
    tiles.push({
      id: 'media',
      title: 'Media',
      theme: 'media',
      healthKey: modules.jellyfin ? 'jellyfin' : undefined,
      route: '/media/',
      icon: <IconMedia />,
    });
    tiles.push({
      id: 'settings',
      title: 'Settings',
      theme: 'network',
      healthKey: modules.deco ? 'deco' : undefined,
      route: '/settings/',
      icon: <IconSettings />,
    });
    if (modules.cinema) {
      tiles.push({
        id: 'cinema',
        title: 'Home Cinema',
        theme: 'cinema',
        healthKey: 'cinema',
        route: null,
        external: true,
        icon: <IconCinema />,
      });
    }
    if (modules.roku || modules.androidTv) {
      tiles.push({
        id: 'preferredTv',
        title: 'Watch',
        theme: 'tv',
        healthKey: modules.roku ? 'roku' : 'androidTv',
        route: '/settings/devices/configs/',
        icon: <IconTv />,
      });
    }
    return tiles;
  }, [modules, modulesReady]);

  const openTile = (tile: FeatureTile) => {
    if (tile.id === 'preferredTv' && mediaStatusActive) {
      navigate(appPath('/now-playing'));
      return;
    }
    if (tile.route) {
      navigate(appPath(tile.route));
      return;
    }
    if (tile.external && cfg?.urls.cinema) {
      window.location.href = cfg.urls.cinema;
    }
  };

  const runQuickAction = async (action: QuickAction) => {
    setActionMsg('');
    setBusy(true);
    try {
      if (action.type === 'deco_reboot') {
        setConfirmDeco(true);
        return;
      }
      if (action.type === 'relax_wizard') {
        setRelaxOpen(true);
        return;
      }
      if (action.type === 'link' && action.url) {
        window.location.href = action.url;
        return;
      }
      if (action.type === 'ha_scene') {
        if (!action.entityId) {
          setActionMsg(`Set entityId for “${action.label}” in config/services.json`);
          return;
        }
        await api('/api/ha/services/scene/turn_on', {
          method: 'POST',
          body: JSON.stringify({ entity_id: action.entityId }),
        });
        setActionMsg(`${action.label} started`);
      }
      if (action.type === 'ha_toggle' && action.entityId) {
        const domain = action.entityId.split('.')[0];
        await api(`/api/ha/services/${domain}/toggle`, {
          method: 'POST',
          body: JSON.stringify({ entity_id: action.entityId }),
        });
        setActionMsg(`Toggled ${action.label}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmReboot = async () => {
    setBusy(true);
    try {
      await api('/api/deco/reboot', { method: 'POST', body: JSON.stringify({ confirm: true }) });
      setActionMsg('Deco reboot requested — Wi‑Fi may drop for a few minutes');
      setConfirmDeco(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stopCast = async () => {
    await api('/api/cinema/cast/session', { method: 'DELETE' });
    await refresh();
  };

  const cinemaTitle = cinemaLive
    ? cinemaHeadline(cinemaItem, cinemaNp?.entity?.attributes?.media_title)
    : '';
  const cinemaPosTicks = cinemaNp?.feed?.PlayState?.PositionTicks;
  const cinemaDurTicks = cinemaItem?.RunTimeTicks;
  const cinemaPos = typeof cinemaPosTicks === 'number' ? cinemaPosTicks / 10_000_000 : Number(cinemaNp?.entity?.attributes?.media_position || 0);
  const cinemaDur = typeof cinemaDurTicks === 'number' ? cinemaDurTicks / 10_000_000 : Number(cinemaNp?.entity?.attributes?.media_duration || 0);
  const cinemaClock =
    cinemaLive && cinemaDur > 0
      ? `${formatMediaTime(cinemaPos)} / ${formatMediaTime(cinemaDur)}`
      : '';

  const haHint = health?.services.homeAssistant?.hint;
  let revealI = 0;

  return (
    <Panel
      title="Smart Home Control Center"
      disableScrollJump
      className="panel--hub"
      belowHeader={
        <>
          {error ? <p className="error">{error}</p> : null}
          {health?.maintenance?.active ? (
            <p className="muted health-maintenance-banner">
              <strong>{health.maintenance.label}</strong> is restarting — some services may be
              unavailable until {new Date(health.maintenance.expectedUpAt).toLocaleTimeString()}.
            </p>
          ) : null}
          {haHint ? <p className="error">{haHint}</p> : null}
          {actionMsg ? <p className="muted">{actionMsg}</p> : null}
          {cast ? (
            <div className="hub-cast">
              <div className="hub-cast__text">
                <strong>Cinema: {cast.title || 'Playing'}</strong>
                <span>{cast.subtitle || ''}</span>
              </div>
              <Button size="small" variant="danger" onClick={stopCast}>
                Stop cast
              </Button>
            </div>
          ) : null}
        </>
      }
    >
      <div className="hub">
        <Reveal className="hub-tiles" cascade>
          {featureTiles.map((tile) => {
            const isMediaStatusTile = tile.id === 'preferredTv' && mediaStatusActive;
            const tileTitle = tile.title;
            const nested = actionsByParent.get(tile.healthKey || tile.id) || [];
            const branded =
              tile.theme === 'smart' ||
              tile.theme === 'photos' ||
              tile.theme === 'media' ||
              tile.theme === 'network' ||
              tile.theme === 'cinema' ||
              tile.theme === 'tv';
            const i = revealI++;
            return (
              <div
                key={tile.id}
                className="hub-tile"
                data-theme={tile.theme}
                style={{ '--reveal-i': i } as CSSProperties}
              >
                {/* Branded icons sit outside the hit target so they can overlap the panel as violators. */}
                {branded ? tile.icon : null}
                <div className={`hub-tile__chrome${branded && nested.length ? ' hub-tile__chrome--split' : ''}`}>
                  <button type="button" className="hub-tile__hit" onClick={() => openTile(tile)}>
                    <div className="hub-tile__header">
                      {!branded ? tile.icon : null}
                      <div className="hub-tile__titles">
                        <div className="hub-tile__title">{tileTitle}</div>
                        {isMediaStatusTile ? (
                          <div className="hub-tile__status hub-tile__status--ok">
                            {mediaStatusLine || mediaStatusTitle || 'Active'}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </button>
                  {branded && nested.length ? (
                    <div className="hub-tile__actions hub-tile__actions--inline row">
                      {nested.map((action) => (
                        <Button
                          key={action.id}
                          size="small"
                          variant={action.type === 'deco_reboot' ? 'danger' : 'gold'}
                          disabled={busy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void runQuickAction(action);
                          }}
                        >
                          {action.type === 'deco_reboot' ? (
                            <>
                              <span className="hub-tile__action-label hub-tile__action-label--short">
                                reboot
                              </span>
                              <span className="hub-tile__action-label hub-tile__action-label--full">
                                {action.label}
                              </span>
                            </>
                          ) : (
                            action.label
                          )}
                        </Button>
                      ))}
                    </div>
                  ) : null}
                </div>
                {!branded && nested.length ? (
                  <div className="hub-tile__actions row">
                    {nested.map((action) => (
                      <Button
                        key={action.id}
                        size="small"
                        variant={action.type === 'deco_reboot' ? 'danger' : 'gold'}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void runQuickAction(action);
                        }}
                      >
                        {action.label}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </Reveal>

        <HomeTodayModule />

        {/* Keep outside Reveal — cascade transform animations leave identity matrices that
            make position:fixed contribute to sideways overscroll on Firefox Android.
            Omitted on kiosk: micro-drawer peek already surfaces Now Playing. */}
        {showHubNpTile ? (
          <div
            className={`hub-tile hub-tile--now-playing${npLateAppear ? ' status-card--appear' : ''}`}
            data-theme="now-playing"
          >
            <button type="button" className="hub-tile__hit" onClick={() => navigate(appPath('/now-playing'))}>
              <div className="hub-tile__header hub-tile__header--np">
                {hubNpArt ? (
                  <ResponsiveImg
                    key={nowPlaying ? mediaArtCacheKey(nowPlaying) : cinemaTitle}
                    className="hub-tile__art"
                    src={hubNpArt}
                    preset="hubNpArt"
                    alt=""
                    loading="eager"
                  />
                ) : (
                  <IconNowPlaying size={32} />
                )}
                <div className="hub-tile__titles">
                  <div className="hub-tile__title">Now Playing</div>
                  <div className="hub-tile__status hub-tile__status--ok">Active</div>
                </div>
                <div className="hub-tile__meta hub-tile__meta--np">
                  {nowPlaying ? (
                    <NowPlayingTitle
                      title={nowPlayingHeadline(nowPlaying, meta)}
                      meta={meta}
                      className="hub-tile__np-title"
                    />
                  ) : (
                    <NowPlayingTitle title={cinemaTitle} meta={null} className="hub-tile__np-title" />
                  )}
                  <span>
                    {nowPlaying
                      ? `${mediaDeviceLabel(nowPlaying)} · tap to open`
                      : `Home Cinema${cinemaClock ? ` · ${cinemaClock}` : ''} · tap to open`}
                  </span>
                </div>
              </div>
            </button>
          </div>
        ) : null}

        {confirmDeco ? (
          <div className="modal-backdrop">
            <div className="modal">
              <h3>Reboot Deco?</h3>
              <p>All devices on the mesh will lose connection for a few minutes.</p>
              <div className="row">
                <Button variant="danger" disabled={busy} onClick={confirmReboot}>
                  {busy ? 'Rebooting…' : 'Yes, reboot'}
                </Button>
                <Button disabled={busy} onClick={() => setConfirmDeco(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        ) : null}
        {relaxOpen ? <RelaxWizard onClose={() => setRelaxOpen(false)} /> : null}
      </div>
    </Panel>
  );
}
