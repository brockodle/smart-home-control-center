import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Button from './Button';
import {
  WEATHER_SIM_PRESETS,
  clearDevDebugOverrides,
  patchWeatherSim,
  setAmbientForced,
  setFxPaused,
  setWeatherLocationMode,
  setWeatherSimFromPreset,
  toggleDevDebugPanel,
  useDevDebug,
  type WeatherSimPresetId,
} from '../lib/devDebug';
import type { WeatherLocationMode } from '../lib/weatherNetworkPolicy';
import { useWeatherLocationPolicySnapshot } from '../lib/weatherLocation';
import { useWeatherFxQuality } from '../lib/weatherFxPrefs';
import { api } from '../lib/api';
import { appPath } from '../lib/trailingSlash';
import { DEV_DEBUG_GESTURE_HINT, DEV_DEBUG_KEY_HINT } from '../lib/useDevDebugTriggers';

type ServiceHealth = {
  ok: boolean;
  configured: boolean;
  error?: string;
  hint?: string;
  status?: number;
};

type HealthPayload = {
  services: Record<string, ServiceHealth>;
};

const SERVICE_LABELS: Record<string, string> = {
  homeAssistant: 'Home Assistant',
  jellyfin: 'Jellyfin',
  immich: 'Immich',
  cinema: 'Home Cinema',
  deco: 'Deco Wi‑Fi',
  auth: 'Auth API',
  androidTv: 'Android TV',
  roku: 'Rock U',
  igdb: 'IGDB',
};

function healthSubhead(value?: ServiceHealth): { label: string; tone: 'ok' | 'bad' | 'warn' } {
  if (!value) return { label: 'Unknown', tone: 'warn' };
  if (!value.configured) return { label: 'Not configured', tone: 'warn' };
  if (value.status === 403) return { label: 'Blocked', tone: 'bad' };
  if (value.ok) return { label: 'Healthy', tone: 'ok' };
  if (value.error) return { label: 'Error', tone: 'bad' };
  return { label: 'Unreachable', tone: 'bad' };
}

function autoPolicySignalLabel(snap: {
  connectionType: string;
  onPrivateLan: boolean | null;
}): string {
  if (snap.connectionType === 'wifi' || snap.connectionType === 'ethernet') {
    return `${snap.connectionType}`;
  }
  if (snap.connectionType === 'cellular') return 'cellular';
  if (snap.onPrivateLan === true) return 'private LAN';
  if (snap.onPrivateLan === false) return 'public network';
  return 'viewport heuristic';
}

function DevDebugServiceHealth() {
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<HealthPayload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void api<HealthPayload>('/api/health')
      .then((data) => {
        if (!cancelled) setHealth(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setHealth(null);
          setError(err instanceof Error ? err.message : 'Health check failed');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const entries = health
    ? Object.entries(health.services).filter(([key]) => key !== 'roku')
    : [];

  return (
    <details
      className="dev-debug__details"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary className="dev-debug__section-title">Service health</summary>
      {loading ? <p className="muted dev-debug__note">Checking…</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {!loading && !error && entries.length === 0 ? (
        <p className="muted dev-debug__note">No services reported.</p>
      ) : null}
      {entries.length ? (
        <ul className="dev-debug__health-list">
          {entries.map(([key, value]) => {
            const { label: statusLabel, tone } = healthSubhead(value);
            return (
              <li key={key} className="dev-debug__health-row" title={value.error || statusLabel}>
                <span className="dev-debug__health-name">
                  {SERVICE_LABELS[key] || key}
                </span>
                <span className={`dev-debug__health-status dev-debug__health-status--${tone}`}>
                  <span className={`dev-debug__health-dot dev-debug__health-dot--${tone}`} aria-hidden />
                  {statusLabel}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </details>
  );
}

export default function DevDebugPanel() {
  const debug = useDevDebug();
  const navigate = useNavigate();
  const { quality, setQuality, reducedMotion } = useWeatherFxQuality();
  const locPolicy = useWeatherLocationPolicySnapshot();

  if (!debug.panelOpen) return null;

  const autoIsRoaming = locPolicy.autoPolicy === 'device';
  const autoLabel = autoIsRoaming ? 'Roaming' : 'Stationary';
  const currentModeLabel =
    debug.weatherLocationMode === 'auto'
      ? `Auto → ${autoLabel}`
      : debug.weatherLocationMode === 'roaming'
        ? 'Roaming'
        : 'Stationary';
  const locationModeHelp = [
    'Auto picks Stationary on private LAN / wifi (manual sticky) or Roaming on cellular / public (device geo).',
    'Roaming always uses device geo; Stationary keeps manual overrides.',
    `This device signal: ${autoPolicySignalLabel(locPolicy)}.`,
  ].join(' ');

  return (
    <div className="dev-debug" role="dialog" aria-label="Debug panel">
      <div className="dev-debug__scrim" onClick={() => toggleDevDebugPanel(false)} />
      <aside className="dev-debug__panel">
        <header className="dev-debug__head">
          <h2 className="dev-debug__title">Debug</h2>
          <Button size="small" onClick={() => toggleDevDebugPanel(false)}>
            Close
          </Button>
        </header>

        <p className="dev-debug__hints muted">
          {DEV_DEBUG_KEY_HINT}
          <br />
          {DEV_DEBUG_GESTURE_HINT}
        </p>

        <section className="dev-debug__section">
          <h3 className="dev-debug__section-title dev-debug__section-title--with-info">
            Weather location mode
            <span className="dev-debug__info">
              <button
                type="button"
                className="dev-debug__info-btn"
                aria-label="Weather location mode help"
                title={locationModeHelp}
              >
                i
              </button>
            </span>
          </h3>
          <div className="dev-debug__info-bubble" role="tooltip">
            {locationModeHelp}
          </div>
          <p className="muted dev-debug__note">current mode: {currentModeLabel}</p>
          <div className="dev-debug__chips">
            {(
              [
                ['auto', 'Auto'],
                ['roaming', autoIsRoaming ? 'Roaming · auto' : 'Roaming'],
                ['stationary', !autoIsRoaming ? 'Stationary · auto' : 'Stationary'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`dev-debug__chip${
                  debug.weatherLocationMode === id ? ' dev-debug__chip--on' : ''
                }${
                  debug.weatherLocationMode === 'auto' &&
                  ((id === 'roaming' && autoIsRoaming) ||
                    (id === 'stationary' && !autoIsRoaming))
                    ? ' dev-debug__chip--hint'
                    : ''
                }`}
                onClick={() => setWeatherLocationMode(id as WeatherLocationMode)}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        <section className="dev-debug__section">
          <h3 className="dev-debug__section-title">Weather simulate</h3>
          <div className="dev-debug__chips">
            {WEATHER_SIM_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`dev-debug__chip${
                  debug.weatherSim?.presetId === p.id ? ' dev-debug__chip--on' : ''
                }`}
                onClick={() =>
                  setWeatherSimFromPreset(
                    debug.weatherSim?.presetId === p.id ? null : (p.id as WeatherSimPresetId)
                  )
                }
              >
                {p.label}
              </button>
            ))}
          </div>
          {debug.weatherSim ? (
            <div className="dev-debug__sliders">
              <label className="dev-debug__field">
                Temp °{debug.weatherSim.unit}
                <input
                  type="range"
                  min={-10}
                  max={110}
                  value={debug.weatherSim.temperature}
                  onChange={(e) => patchWeatherSim({ temperature: Number(e.target.value) })}
                />
                <span>{debug.weatherSim.temperature}°</span>
              </label>
              <label className="dev-debug__field">
                Wind mph
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={debug.weatherSim.windSpeed}
                  onChange={(e) => patchWeatherSim({ windSpeed: Number(e.target.value) })}
                />
                <span>{debug.weatherSim.windSpeed}</span>
              </label>
              <Button
                size="small"
                variant={debug.weatherSim.isNight ? 'gold' : 'default'}
                onClick={() => patchWeatherSim({ isNight: !debug.weatherSim?.isNight })}
              >
                {debug.weatherSim.isNight ? 'Night moon' : 'Day sun'}
              </Button>
              <Button size="small" onClick={() => setWeatherSimFromPreset(null)}>
                Clear weather sim
              </Button>
            </div>
          ) : (
            <p className="muted dev-debug__note">Live Open-Meteo data (no override)</p>
          )}
        </section>

        <section className="dev-debug__section">
          <h3 className="dev-debug__section-title">Weather FX</h3>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button
              size="small"
              variant={quality === 'light' ? 'gold' : 'default'}
              disabled={reducedMotion}
              onClick={() => setQuality('light')}
            >
              Light
            </Button>
            <Button
              size="small"
              variant={quality === 'full' ? 'gold' : 'default'}
              disabled={reducedMotion}
              onClick={() => setQuality('full')}
            >
              Full WebGL
            </Button>
            <Button
              size="small"
              variant={debug.fxPaused ? 'gold' : 'default'}
              onClick={() => setFxPaused(!debug.fxPaused)}
            >
              {debug.fxPaused ? 'Resume FX' : 'Pause FX'}
            </Button>
            <Button
              size="small"
              variant={debug.ambientForced ? 'gold' : 'default'}
              onClick={() => setAmbientForced(!debug.ambientForced)}
            >
              {debug.ambientForced ? 'Ambient forced' : 'Force ambient'}
            </Button>
          </div>
        </section>

        <section className="dev-debug__section">
          <DevDebugServiceHealth />
        </section>

        <section className="dev-debug__section">
          <h3 className="dev-debug__section-title">Jump</h3>
          <div className="dev-debug__chips">
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/smart/weather'));
                toggleDevDebugPanel(false);
              }}
            >
              Weather
            </button>
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/smart/controls'));
                toggleDevDebugPanel(false);
              }}
            >
              Smart controls
            </button>
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/now-playing'));
                toggleDevDebugPanel(false);
              }}
            >
              Now Playing
            </button>
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/settings/devices/display'));
                toggleDevDebugPanel(false);
              }}
            >
              Display settings
            </button>
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/media/up-next'));
                toggleDevDebugPanel(false);
              }}
            >
              Up Next
            </button>
            <button
              type="button"
              className="dev-debug__chip"
              onClick={() => {
                navigate(appPath('/'));
                toggleDevDebugPanel(false);
              }}
            >
              Hub
            </button>
          </div>
        </section>

        <section className="dev-debug__section">
          <Button size="small" variant="danger" onClick={() => clearDevDebugOverrides()}>
            Clear all overrides
          </Button>
        </section>
      </aside>
    </div>
  );
}
