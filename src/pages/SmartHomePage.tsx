import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import { appPath } from '../lib/trailingSlash';
import { api } from '../lib/api';
import {
  isInteractionPaused,
  runWhenTrulyIdle,
  useMountAfterInteraction,
  usePageEnterGate,
} from '../lib/interactionPriority';
import {
  isNowPlayingCandidate,
  mediaDeviceLabel,
} from '../lib/nowPlaying';
import {
  dedupeMediaPlayersForControls,
  mediaPlayerVisibleInControls,
} from '../lib/mediaPlayerSpeakers';
import type { ServicesConfig } from '../lib/types';
import { type CameraItem, type HaEntity } from './smart/haTypes';
import ControlsTab from './smart/ControlsTab';
import CamerasTab from './smart/CamerasTab';
import AutomationTab from './smart/AutomationTab';
import WeatherTab from './smart/WeatherTab';

export default function SmartHomePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [cfg, setCfg] = useState<ServicesConfig | null>(null);
  const [entities, setEntities] = useState<HaEntity[]>([]);
  const [countsByDomain, setCountsByDomain] = useState<
    Record<string, { total: number; unavailable: number }>
  >({});
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [hint, setHint] = useState('');
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const weatherImmersive = location.pathname.includes('/weather');
  const haEntitiesFetched = useRef(false);

  const refresh = async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const [config, data] = await Promise.all([
        api<ServicesConfig>('/api/health/config'),
        api<{
          entities: HaEntity[];
          countsByDomain?: Record<string, { total: number; unavailable: number }>;
          hint?: string;
          error?: string;
        }>('/api/ha/entities'),
      ]);
      setCfg(config);
      setEntities(data.entities || []);
      setCountsByDomain(data.countsByDomain || {});
      setError(data.error || '');
      setHint(data.hint || '');
      haEntitiesFetched.current = true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (initial) setLoading(false);
    }
  };

  const mediaActive = entities.some((e) => isNowPlayingCandidate(e));
  const pageReady = usePageEnterGate();

  useMountAfterInteraction(() => {
    if (weatherImmersive) {
      // Weather doesn't need the HA entity dump — avoid a heavy main-thread parse.
      void api<ServicesConfig>('/api/health/config')
        .then((config) => setCfg(config))
        .catch(() => {
          /* ignore */
        })
        .finally(() => setLoading(false));
      return;
    }
    void refresh(true);
  });

  // Cold Back from Weather: mount skipped entities — load them when leaving weather.
  useEffect(() => {
    if (!pageReady || weatherImmersive) return;
    if (haEntitiesFetched.current) return;
    void refresh(true);
  }, [pageReady, weatherImmersive]);

  useEffect(() => {
    if (!pageReady || weatherImmersive) return;
    const ms = mediaActive ? 4000 : 12000;
    const id = setInterval(() => {
      if (isInteractionPaused()) return;
      runWhenTrulyIdle(() => {
        if (isInteractionPaused()) return;
        void refresh(false);
      }, 1200);
    }, ms);
    return () => clearInterval(id);
  }, [pageReady, mediaActive, weatherImmersive]);

  // Smooth playhead while playing without hammering HA (not on weather FX).
  useEffect(() => {
    if (!mediaActive || weatherImmersive) return;
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, [mediaActive, weatherImmersive]);

  const cameras = useMemo((): CameraItem[] => {
    const ha = entities
      .filter((e) => e.domain === 'camera' && !e.entity_id.includes('last_recording'))
      .map((e): CameraItem => ({ ...e, kind: 'ha' }));
    const lan = (cfg?.lanCameras || []).map(
      (c): CameraItem => ({
        entity_id: `lan.${c.id}`,
        lanId: c.id,
        name: c.name,
        domain: 'camera',
        state: 'streaming',
        kind: 'mjpeg',
        attributes: { brand: 'ustreamer' },
      })
    );
    return [...ha, ...lan];
  }, [entities, cfg?.lanCameras]);
  const cameraAccessories = useMemo(
    () =>
      entities.filter((e) =>
        ['sensor', 'event', 'binary_sensor', 'number', 'switch', 'siren', 'camera'].includes(e.domain)
      ),
    [entities]
  );

  /** Prefer configured media/remote allowlists so stale cast junk stays hidden.
   * Nest/Echo speakers are also included even when missing from the allowlist.
   * Duplicate HA entities for the same device (Rivendell/Game Room TV, Power Crystal/_2) collapse to one card. */
  const controlEntities = useMemo(() => {
    const mediaAllow = cfg?.homeAssistant?.mediaPlayers;
    const remoteAllow = cfg?.homeAssistant?.remotes;
    const preferred = cfg?.homeAssistant?.castTargetEntityId || null;
    const filtered = entities.filter((e) => {
      if (e.domain === 'media_player') {
        return mediaPlayerVisibleInControls(
          e.entity_id,
          mediaAllow,
          e.name || '',
          e.attributes?.device_class
        );
      }
      if (e.domain === 'remote' && remoteAllow?.length) return remoteAllow.includes(e.entity_id);
      return true;
    });
    const media = filtered.filter((e) => e.domain === 'media_player');
    const rest = filtered.filter((e) => e.domain !== 'media_player');
    const dedupedMedia = dedupeMediaPlayersForControls(media, {
      preferredId: preferred,
      allowlist: mediaAllow,
      labelFor: (e) =>
        mediaDeviceLabel({
          entity_id: e.entity_id,
          domain: 'media_player',
          state: e.state,
          name: e.name,
          attributes: e.attributes,
        }),
    });
    return [...dedupedMedia, ...rest];
  }, [
    entities,
    cfg?.homeAssistant?.mediaPlayers,
    cfg?.homeAssistant?.remotes,
    cfg?.homeAssistant?.castTargetEntityId,
  ]);

  void tick;

  if (location.pathname === '/smart' || location.pathname === '/smart/') {
    return <Navigate to={appPath('/smart/controls')} replace />;
  }

  if (location.pathname.includes('/sync') && !location.pathname.includes('/automation')) {
    return <Navigate to={appPath('/smart/automation/sync')} replace />;
  }

  if (
    location.pathname.includes('/automation/relax') &&
    !location.pathname.includes('/automations')
  ) {
    return <Navigate to={appPath('/smart/automation/automations')} replace />;
  }

  const tab = location.pathname.includes('/weather')
    ? 'weather'
    : location.pathname.includes('/automation')
      ? 'automation'
      : location.pathname.includes('/cameras')
        ? 'cameras'
        : 'controls';

  const lightStats = countsByDomain.light;
  const setupHint =
    (lightStats?.total ?? 0) <= 2
      ? 'DIRIGERA is not linked in HA yet (only Ring lights show). Hub is at https://device.example:8443 and advertises Matter. In HA: add Matter → ws://127.0.0.1:5580/ws, then commission the hub — or HomeKit Device / bash ~/Docker/smart-home/scripts/dirigera-pair.sh.'
      : '';

  return (
    <Panel
      title={tab === 'weather' ? 'Weather' : 'Smart Home'}
      fallbackUrl={tab === 'weather' ? undefined : cfg?.urls.homeAssistant}
      flushBody={tab === 'cameras' || tab === 'weather'}
      disableScrollJump
      className={tab === 'weather' ? 'panel--weather-immersive' : ''}
      actions={
        tab === 'weather' ? undefined : (
        <div className="subtabs">
          <Button
            size="small"
            variant={tab === 'controls' ? 'gold' : 'default'}
              onClick={() => navigate(appPath('/smart/controls'))}
          >
            Controls
          </Button>
            <Button
              size="small"
              variant={tab === 'automation' ? 'gold' : 'default'}
              onClick={() => navigate(appPath('/smart/automation/automations'))}
            >
              Automation
          </Button>
          <Button
            size="small"
            variant={tab === 'cameras' ? 'gold' : 'default'}
              onClick={() => navigate(appPath('/smart/cameras'))}
          >
            Cameras
          </Button>
            <Button
              size="small"
              onClick={() => navigate(appPath('/smart/weather'))}
            >
              Weather
          </Button>
        </div>
        )
      }
    >
      {loading && (tab === 'controls' || tab === 'cameras') ? (
        <Loader label="Loading devices…" />
      ) : (
        <Reveal key={tab} className={`tab-panel${tab === 'weather' ? ' tab-panel--weather' : ''}`}>
          {setupHint && tab === 'controls' ? (
            <p className="muted smart-discover-hint">{setupHint}</p>
          ) : null}
          {tab === 'controls' ? (
            <ControlsTab
              entities={controlEntities}
              preferredMediaPlayer={cfg?.homeAssistant?.castTargetEntityId || null}
              mediaAllowlist={cfg?.homeAssistant?.mediaPlayers || null}
              error={error}
              hint={hint}
              query={query}
              onQuery={setQuery}
              onRefresh={() => refresh(false)}
            />
          ) : tab === 'automation' ? (
            <AutomationTab />
          ) : tab === 'weather' ? (
            <WeatherTab onBack={() => navigate(appPath(cfg?.modules?.homeAssistant === false ? '/' : '/smart/controls'))} />
          ) : (
            <CamerasTab
              cameras={cameras}
              accessories={cameraAccessories}
              onRefresh={() => refresh(false)}
            />
          )}
        </Reveal>
      )}
    </Panel>
  );
}
