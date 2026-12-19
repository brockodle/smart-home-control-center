import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import DisplayAwakeControl from '../components/DisplayAwakeControl';
import WeatherFxQualityControl from '../components/WeatherFxQualityControl';
import HubWindowWallpaperControl from '../components/HubWindowWallpaperControl';
import WifiDebugWizard, { type WifiDebugPublic } from '../components/WifiDebugWizard';
import { api } from '../lib/api';
import { useNowPlayingShell } from '../lib/nowPlaying';
import { appPath } from '../lib/trailingSlash';
import {
  afterSelectionTransition,
  useMountAfterInteraction,
  usePageEnterGate,
} from '../lib/interactionPriority';

type HostHealth = {
  host: string;
  cpus: number;
  cpuPercent?: number;
  load: number[];
  memory: { totalMb: number; usedMb: number; usedPercent: number };
  disk: { totalBytes: number; usedBytes: number; usedPercent: number };
  uptimeSec: number;
};

type Container = {
  name: string;
  cpu: string;
  cpuRaw?: string;
  memUsage: string;
  memPercent: string;
  netIO: string;
  blockIO: string;
  status: string;
};

type ManagedService = {
  id: string;
  label: string;
  container: string;
  running?: boolean;
};

type MaintenanceState = {
  active: boolean;
  kind: 'container' | 'host';
  label: string;
  expectedUpAt: string;
};

type HealthServices = {
  maintenance?: MaintenanceState | null;
  services: Record<string, ServiceHealth | AndroidTvHealth | RokuHealth>;
};

type ServiceHealth = {
  ok: boolean;
  configured: boolean;
  status?: number;
  error?: string;
};

type AndroidTvDeviceRow = {
  id: string;
  name: string;
  host: string;
  port: number;
  enabled: boolean;
  serial: string;
  preferred?: boolean;
  wifiDebug?: WifiDebugPublic;
};

type AndroidTvHealth = {
  ok: boolean;
  configured: boolean;
  enabled?: boolean;
  adbInstalled?: boolean;
  adbExecutable?: string;
  preferredTv?: string | null;
  wifiDebugEditable?: boolean;
  devices?: AndroidTvDeviceRow[];
  device?: {
    id: string;
    name: string;
    host: string;
    port: number;
    serial: string;
  } | null;
  lastLaunch?: {
    at: string;
    code: string;
    success: boolean;
    message: string;
    provider?: string;
    appOpened: boolean;
    titleOpened: boolean;
    playbackConfirmed: boolean;
  } | null;
};

type RokuHealth = {
  ok: boolean;
  configured: boolean;
  enabled?: boolean;
  preferredTv?: string | null;
  reachable?: boolean;
  limitedMode?: boolean;
  error?: string;
  hint?: string;
  devices?: Array<{
    id: string;
    name: string;
    host: string;
    port: number;
    enabled?: boolean;
    preferred?: boolean;
  }>;
  device?: { id: string; name: string; host: string; port: number } | null;
};

type ProviderRow = {
  key: string;
  displayName: string;
  packageName: string;
  installed: boolean;
};

function fmtBytes(n: number) {
  if (!n) return '—';
  const gb = n / (1024 ** 3);
  return `${gb.toFixed(1)} GB`;
}

function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return `${d}d ${h}h`;
}

/** Compact Docker ps Status for mobile (e.g. "Up 3 days" → "3d"). */
function fmtContainerUptime(status: string): string {
  const s = status.trim();
  if (!s) return '—';
  if (/^Exited\b/i.test(s)) return 'exited';
  if (/^Created\b/i.test(s)) return 'created';
  if (/^Restarting\b/i.test(s)) return 'restarting';
  if (/^Paused\b/i.test(s)) return 'paused';
  if (!/^Up\b/i.test(s)) return s;

  if (/about an hour/i.test(s)) return '~1h';
  if (/less than a second/i.test(s)) return '<1s';

  const m = s.match(
    /Up(?:\s+About)?\s+(\d+)\s+(seconds?|minutes?|hours?|days?|weeks?|months?)/i
  );
  if (!m) return s.replace(/^Up\s+/i, '');

  const n = m[1];
  const unit = m[2].toLowerCase();
  if (unit.startsWith('month')) return `${n}mo`;
  if (unit.startsWith('week')) return `${n}w`;
  if (unit.startsWith('day')) return `${n}d`;
  if (unit.startsWith('hour')) return `${n}h`;
  if (unit.startsWith('minute')) return `${n}m`;
  return `${n}s`;
}

export type HealthEmbedTab = 'devices' | 'server';

type HealthPageProps = {
  /** Settings umbrella: render tab body only (no Panel / legacy Health tabs). */
  embeddedTab?: HealthEmbedTab;
};

export default function HealthPage({ embeddedTab }: HealthPageProps = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const { active: npActive } = useNowPlayingShell();
  const [host, setHost] = useState<HostHealth | null>(null);
  const [containers, setContainers] = useState<Container[]>([]);
  const [auth, setAuth] = useState<ServiceHealth | null>(null);
  const [androidTv, setAndroidTv] = useState<AndroidTvHealth | null>(null);
  const [selectedTvId, setSelectedTvId] = useState<string | null>(null);
  const selectedTvIdRef = useRef<string | null>(null);
  const [tvStateById, setTvStateById] = useState<Record<string, string>>({});
  const [providersById, setProvidersById] = useState<Record<string, ProviderRow[]>>({});
  const [tvMsg, setTvMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tvBusy, setTvBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [wifiWizardOpen, setWifiWizardOpen] = useState(false);
  const [managedServices, setManagedServices] = useState<ManagedService[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceState | null>(null);
  const [restartTarget, setRestartTarget] = useState<ManagedService | null>(null);
  const [rebootOpen, setRebootOpen] = useState(false);
  const [rebootConfirm, setRebootConfirm] = useState('');
  const [opsError, setOpsError] = useState('');
  const pollBackoffRef = useRef(12000);

  const tvDevices = useMemo(
    () => (androidTv?.devices || []).filter((d) => d.enabled !== false),
    [androidTv?.devices]
  );
  const activeTv = useMemo(
    () => (selectedTvId ? tvDevices.find((d) => d.id === selectedTvId) ?? null : null),
    [selectedTvId, tvDevices]
  );
  const wifiEditable = Boolean(androidTv?.wifiDebugEditable);

  const onWifiDebugApplied = useCallback(
    ({
      host: nextHost,
      port: nextPort,
      wifiDebug,
    }: {
      host: string;
      port: number;
      wifiDebug: WifiDebugPublic;
    }) => {
      setAndroidTv((prev) => {
        if (!prev) return prev;
        const focusId = selectedTvIdRef.current;
        return {
          ...prev,
          devices: (prev.devices || []).map((d) =>
            d.id === focusId ? { ...d, host: nextHost, port: nextPort, wifiDebug } : d
          ),
        };
      });
    },
    []
  );

  useEffect(() => {
    selectedTvIdRef.current = selectedTvId;
  }, [selectedTvId]);

  useEffect(() => {
    setWifiWizardOpen(false);
  }, [selectedTvId]);

  const refreshTvExtras = async (deviceId: string | null | undefined, refreshApps = false) => {
    if (!deviceId) return;
    try {
      const status = await api<{ state?: string }>(
        `/api/android-tv/devices/${encodeURIComponent(deviceId)}/status`
      );
      const state = String(status.state || '');
      setTvStateById((prev) => ({ ...prev, [deviceId]: state }));
      const q = refreshApps ? '?refresh=1' : '';
      const prov = await api<{ providers: ProviderRow[] }>(
        `/api/android-tv/devices/${encodeURIComponent(deviceId)}/providers${q}`
      );
      setProvidersById((prev) => ({ ...prev, [deviceId]: prov.providers || [] }));
    } catch (err) {
      setTvMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const refresh = async (initial = false, markBusy = false) => {
    if (markBusy) setBusy(true);
    if (initial) setLoading(true);
    try {
      const [h, c, services, opsResult] = await Promise.all([
        api<HostHealth>('/api/health/host'),
        api<{ containers: Container[] }>('/api/health/containers'),
        api<HealthServices>('/api/health'),
        api<{ services: ManagedService[]; maintenance: MaintenanceState | null }>(
          '/api/health/ops/catalog'
        ).then(
          (data) => ({ ok: true as const, data }),
          (err) => ({
            ok: false as const,
            error: err instanceof Error ? err.message : String(err),
            data: { services: [] as ManagedService[], maintenance: null },
          })
        ),
      ]);
      const ops = opsResult.data;
      setHost(h);
      setContainers(c.containers || []);
      setManagedServices(ops.services || []);
      setOpsError(opsResult.ok ? '' : opsResult.error);
      setMaintenance(ops.maintenance || services.maintenance || null);
      setAuth((services.services?.auth as ServiceHealth) ?? null);
      const atv = (services.services?.androidTv as AndroidTvHealth) ?? null;
      setAndroidTv(atv);
      setSelectedTvId((prev) => {
        const list = (atv?.devices || []).filter((d) => d.enabled !== false);
        if (prev && list.some((d) => d.id === prev)) return prev;
        return (
          list.find((d) => d.preferred)?.id ||
          atv?.device?.id ||
          list[0]?.id ||
          null
        );
      });
      setError('');
      pollBackoffRef.current = ops.maintenance?.active || services.maintenance?.active ? 30000 : 12000;
      const focusId = selectedTvIdRef.current;
      const list = (atv?.devices || []).filter((d) => d.enabled !== false);
      const resolvedFocus =
        focusId && list.some((d) => d.id === focusId)
          ? focusId
          : list.find((d) => d.preferred)?.id || atv?.device?.id || list[0]?.id;
      // TV extras after chrome/list paint — not on the same frames as the page load.
      afterSelectionTransition(() => {
        void refreshTvExtras(resolvedFocus);
      }, 0);
    } catch (err) {
      if (!maintenance?.active) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (markBusy) setBusy(false);
      if (initial) setLoading(false);
    }
  };

  const pageReady = usePageEnterGate();
  useMountAfterInteraction(() => {
    void refresh(true);
  });
  useEffect(() => {
    if (!pageReady || wifiWizardOpen) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const schedule = () => {
      id = setInterval(() => {
        void refresh(false);
      }, pollBackoffRef.current);
    };
    schedule();
    return () => {
      if (id) clearInterval(id);
    };
  }, [pageReady, maintenance?.active, wifiWizardOpen]);


  const confirmRestart = async () => {
    if (!restartTarget) return;
    setBusy(true);
    try {
      await api(`/api/health/ops/containers/${encodeURIComponent(restartTarget.id)}/restart`, {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      setRestartTarget(null);
      await refresh(false, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const confirmNasReboot = async () => {
    if (rebootConfirm.trim().toUpperCase() !== 'REBOOT') return;
    setBusy(true);
    try {
      await api('/api/health/ops/host/reboot', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      setRebootOpen(false);
      setRebootConfirm('');
      await refresh(false, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const testConnection = async () => {
    const deviceId = selectedTvIdRef.current;
    if (!deviceId) return;
    setTvBusy(true);
    setTvMsg('');
    try {
      const r = await api<{ state?: string }>(
        `/api/android-tv/devices/${encodeURIComponent(deviceId)}/connect`,
        { method: 'POST' }
      );
      const state = String(r.state || 'device');
      setTvStateById((prev) => ({ ...prev, [deviceId]: state }));
      const device = tvDevices.find((d) => d.id === deviceId);
      setTvMsg(`Connected to ${device?.name || deviceId} (${state})`);
      await refreshTvExtras(deviceId, true);
      await refresh(false);
    } catch (err) {
      setTvMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTvBusy(false);
    }
  };

  const refreshApps = async () => {
    const deviceId = selectedTvIdRef.current;
    if (!deviceId) return;
    setTvBusy(true);
    setTvMsg('');
    try {
      await refreshTvExtras(deviceId, true);
      setTvMsg('Provider app list refreshed');
    } finally {
      setTvBusy(false);
    }
  };

  if (!embeddedTab) {
    if (location.pathname.includes('/server')) {
      return <Navigate to={appPath('/settings/server/resources')} replace />;
    }
    if (location.pathname.includes('/devices')) {
      return <Navigate to={appPath('/settings/devices/display')} replace />;
    }
    return <Navigate to={appPath('/settings/devices/display')} replace />;
  }

  const tab = embeddedTab;
  const devicesSub = location.pathname.includes('/configs') ? 'configs' : 'display';
  const serverSub = location.pathname.includes('/containers')
    ? 'containers'
    : location.pathname.includes('/services')
      ? 'services'
      : 'resources';

  const devicesToolbar = (
    <div className="chrome-toolbar settings-subnav">
      <div className="chrome-toolbar__tabs subtabs row">
        <Button
          size="small"
          variant={devicesSub === 'display' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/settings/devices/display'))}
        >
          Display
        </Button>
        <Button
          size="small"
          variant={devicesSub === 'configs' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/settings/devices/configs'))}
        >
          Device configs
        </Button>
      </div>
      <div className="chrome-toolbar__trailing row">
        <Button size="small" disabled={busy} onClick={() => refresh(false, true)}>
          {busy ? '…' : 'Refresh'}
        </Button>
      </div>
    </div>
  );

  const serverToolbar = (
    <div className="chrome-toolbar settings-subnav">
      <div className="chrome-toolbar__tabs subtabs row">
        <Button
          size="small"
          variant={serverSub === 'resources' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/settings/server/resources'))}
        >
          Resources
        </Button>
        <Button
          size="small"
          variant={serverSub === 'services' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/settings/server/services'))}
        >
          Managed services
        </Button>
        <Button
          size="small"
          variant={serverSub === 'containers' ? 'gold' : 'default'}
          onClick={() => navigate(appPath('/settings/server/containers'))}
        >
          Containers
        </Button>
      </div>
      <div className="chrome-toolbar__trailing row">
        <Button size="small" disabled={busy} onClick={() => refresh(false, true)}>
          {busy ? '…' : 'Refresh'}
        </Button>
      </div>
    </div>
  );

  const devicesBody =
    devicesSub === 'display' ? (
      <div className="stack">
        <DisplayAwakeControl playing={npActive} />
        <WeatherFxQualityControl />
        <HubWindowWallpaperControl />
      </div>
    ) : (
      <>
        {androidTv ? (
          <div className="status-card health-tv-card">
            <div className="status-card__name">
              <span className={`dot ${androidTv.ok ? 'dot--ok' : 'dot--bad'}`} />
              Android TV
            </div>
            <div className="status-card__meta">
              {androidTv.enabled ? 'Enabled' : 'Disabled'}
              {' · '}
              {androidTv.adbInstalled ? 'adb available' : 'adb missing'}
              {androidTv.adbExecutable ? ` · ${androidTv.adbExecutable}` : ''}
              {tvDevices.length
                ? ` · ${tvDevices.length} device${tvDevices.length === 1 ? '' : 's'}`
                : ' · no TVs'}
              {activeTv && tvStateById[activeTv.id]
                ? ` · state ${tvStateById[activeTv.id]}`
                : ''}
            </div>
            {tvDevices.length ? (
              <div className="health-tv-list" role="group" aria-label="Android TV devices">
                {tvDevices.map((d) => {
                  const selected = selectedTvId === d.id;
                  const deviceState = tvStateById[d.id];
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={`health-tv-chip${selected ? ' health-tv-chip--selected' : ''}`}
                      onClick={() => {
                        setSelectedTvId(d.id);
                        setTvMsg('');
                        afterSelectionTransition(() => {
                          void refreshTvExtras(d.id, true);
                        });
                      }}
                    >
                      <strong>
                        {d.name}
                        {d.preferred ? ' · preferred' : ''}
                      </strong>
                      <span className="muted">
                        {d.host}:{d.port}
                        {selected && deviceState ? ` · ${deviceState}` : ''}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {androidTv.lastLaunch ? (
              <div className="status-card__meta">
                Last launch: {androidTv.lastLaunch.code}
                {androidTv.lastLaunch.provider ? ` / ${androidTv.lastLaunch.provider}` : ''}
                {' · '}
                app {androidTv.lastLaunch.appOpened ? 'yes' : 'no'}
                {' · '}
                title {androidTv.lastLaunch.titleOpened ? 'yes' : 'no'}
                {' · '}
                playback confirmed {androidTv.lastLaunch.playbackConfirmed ? 'yes' : 'no'}
              </div>
            ) : null}
            {activeTv && (providersById[activeTv.id] || []).length ? (
              <div className="status-card__meta">
                Apps:{' '}
                {(providersById[activeTv.id] || [])
                  .map((p) => `${p.displayName}${p.installed ? '' : ' (missing)'}`)
                  .join(' · ')}
              </div>
            ) : null}
            {tvMsg ? <div className="status-card__meta">{tvMsg}</div> : null}
            {wifiEditable && activeTv ? (
              <div className="health-wifi-debug" key={activeTv.id}>
                <div className="status-card__meta">
                  Wi-Fi debug · {activeTv.name}
                  {activeTv.wifiDebug?.pairingCodeSet ? ' · pairing code saved' : ''}
                  {activeTv.wifiDebug?.pairingPort != null
                    ? ` · pairing :${activeTv.wifiDebug.pairingPort}`
                    : ''}
                </div>
                <p className="muted health-wifi-debug__hint">
                  Use the wizard to pair. Syno mDNS fills connect/pairing ports; you only enter
                  the on-TV code.
                </p>
                <div className="row" style={{ marginTop: 8 }}>
                  <Button
                    size="small"
                    disabled={tvBusy}
                    onClick={() => setWifiWizardOpen(true)}
                  >
                    Pair / Wi-Fi debug…
                  </Button>
                </div>
              </div>
            ) : androidTv && !wifiEditable ? (
              <div className="status-card__meta">
                Edit Wi-Fi debug on the Pi LAN URL (not the public web app).
              </div>
            ) : null}
            <div className="row" style={{ marginTop: 8 }}>
              <Button size="small" disabled={tvBusy || !selectedTvId} onClick={testConnection}>
                Test Connection
              </Button>
              <Button size="small" disabled={tvBusy || !selectedTvId} onClick={refreshApps}>
                Refresh Apps
              </Button>
            </div>
            {wifiWizardOpen && activeTv && wifiEditable ? (
              <WifiDebugWizard
                device={activeTv}
                onClose={() => setWifiWizardOpen(false)}
                onApplied={onWifiDebugApplied}
              />
            ) : null}
          </div>
        ) : (
          <p className="muted">No Android TV devices configured.</p>
        )}
      </>
    );

  const serverBody =
    serverSub === 'resources' ? (
      <>
        {host ? (
          <div className="health-host">
            <div className="status-card">
              <div className="status-card__name">{host.host}</div>
              <div className="status-card__meta">
                Load {host.load.map((n) => n.toFixed(2)).join(' / ')} · {host.cpus} CPUs · up{' '}
                {fmtUptime(host.uptimeSec)}
              </div>
              <div className="health-bars">
                <div>
                  <span>CPU {(host.cpuPercent ?? 0).toFixed(0)}%</span>
                  <div className="meter">
                    <i style={{ width: `${Math.min(100, host.cpuPercent ?? 0)}%` }} />
                  </div>
                  <small>
                    Load {host.load.map((n) => n.toFixed(2)).join(' / ')} · {host.cpus} CPUs
                  </small>
                </div>
                <div>
                  <span>RAM {host.memory.usedPercent.toFixed(0)}%</span>
                  <div className="meter">
                    <i style={{ width: `${Math.min(100, host.memory.usedPercent)}%` }} />
                  </div>
                  <small>
                    {host.memory.usedMb} / {host.memory.totalMb} MB
                  </small>
                </div>
                <div>
                  <span>Disk {host.disk.usedPercent.toFixed(0)}%</span>
                  <div className="meter">
                    <i style={{ width: `${Math.min(100, host.disk.usedPercent)}%` }} />
                  </div>
                  <small>
                    {fmtBytes(host.disk.usedBytes)} / {fmtBytes(host.disk.totalBytes)}
                  </small>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {auth ? (
          <div className="status-card health-auth">
            <div className="status-card__name">
              <span className={`dot ${auth.ok ? 'dot--ok' : 'dot--bad'}`} />
              Auth API
            </div>
            <div className="status-card__meta">
              {auth.ok ? 'Reachable' : 'Unreachable'}
              {' · '}
              {auth.configured ? 'JWT configured' : 'Needs AUTH_API_URL / JWT_SECRET'}
              {auth.status != null ? ` · HTTP ${auth.status}` : ''}
              {auth.error ? ` · ${auth.error}` : ''}
              {' · touchscreen-auth :3010'}
            </div>
          </div>
        ) : null}
      </>
    ) : serverSub === 'services' ? (
      <div className="health-services">
        <h4 className="health-services__title">Managed services</h4>
        {opsError ? (
          <p className="error">Service controls unavailable: {opsError}</p>
        ) : null}
        <div className="health-services__grid">
          {[...managedServices]
            .sort((a, b) => {
              const ca = containers.find((c) => c.name === a.container);
              const cb = containers.find((c) => c.name === b.container);
              const na = Number(String(ca?.cpuRaw || '0').replace(/%/g, '')) || 0;
              const nb = Number(String(cb?.cpuRaw || '0').replace(/%/g, '')) || 0;
              return nb - na;
            })
            .map((svc) => {
            const container = containers.find((c) => c.name === svc.container);
            const status = container?.status || (svc.running ? 'running' : 'unknown');
            const cpuLabel = container?.cpu || container?.cpuRaw;
            const memLabel = container?.memUsage
              ? `${container.memUsage}${container.memPercent ? ` (${container.memPercent})` : ''}`
              : null;
            return (
              <div key={svc.id} className="health-services__card">
                <div className="health-services__meta">
                  <strong>{svc.label}</strong>
                  <span className="muted">{svc.container}</span>
                  <span className="muted">{status}</span>
                  {cpuLabel || memLabel ? (
                    <span
                      className="muted health-services__stats"
                      title={container?.cpuRaw ? `Docker raw CPU: ${container.cpuRaw}` : undefined}
                    >
                      {cpuLabel ? `CPU ${cpuLabel}` : null}
                      {cpuLabel && memLabel ? ' · ' : null}
                      {memLabel ? `RAM ${memLabel}` : null}
                    </span>
                  ) : null}
                </div>
                <Button
                  size="small"
                  variant="danger"
                  disabled={busy || Boolean(maintenance?.active)}
                  onClick={() => setRestartTarget(svc)}
                >
                  Restart
                </Button>
              </div>
            );
          })}
          <div className="health-services__card">
            <div className="health-services__meta">
              <strong className="health-services__host-name">
                {host?.host || 'NAS host'}
              </strong>
              <span className="muted">Host reboot</span>
              <span className="muted">
                All Docker services and this app offline for several minutes
              </span>
            </div>
            <Button
              variant="danger"
              size="small"
              disabled={busy || Boolean(maintenance?.active)}
              onClick={() => setRebootOpen(true)}
            >
              Reboot Server
            </Button>
          </div>
        </div>
        {!managedServices.length && !opsError ? (
          <p className="muted">No managed services configured in homelab.managedServices.</p>
        ) : null}
      </div>
    ) : (
      <div className="health-table-wrap">
        <table className="health-table health-table--containers">
          <thead>
            <tr>
              <th>Container</th>
              <th>CPU</th>
              <th className="health-table__mem">Memory</th>
              <th className="health-table__status">
                <span className="health-table__label-full">Status</span>
                <span className="health-table__label-short">Up</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {[...containers]
              .sort((a, b) => {
                const na = Number(String(a.cpuRaw || '0').replace(/%/g, '')) || 0;
                const nb = Number(String(b.cpuRaw || '0').replace(/%/g, '')) || 0;
                return nb - na;
              })
              .map((c) => (
              <tr key={c.name}>
                <td className="health-table__name">{c.name}</td>
                <td title={c.cpuRaw ? `Docker raw: ${c.cpuRaw}` : undefined}>{c.cpu}</td>
                <td className="health-table__mem">
                  {c.memUsage} ({c.memPercent})
                </td>
                <td className="health-table__status" title={c.status}>
                  <span className="health-table__label-full">{c.status}</span>
                  <span className="health-table__label-short">{fmtContainerUptime(c.status)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!containers.length && !error ? (
          <p className="muted">No container stats yet.</p>
        ) : null}
      </div>
    );

  return (
    <div className="settings-health-embed">
      {tab === 'devices' ? devicesToolbar : serverToolbar}
      {error ? <p className="error">{error}</p> : null}
      {maintenance?.active ? (
        <div className="health-maintenance-banner" role="status">
          <strong>
            {maintenance.kind === 'host' ? 'NAS rebooting' : `Restarting ${maintenance.label}`}
          </strong>
          <span className="muted">
            {' '}
            — services may be unavailable until{' '}
            {new Date(maintenance.expectedUpAt).toLocaleTimeString()}
          </span>
        </div>
      ) : null}
      {loading && !host && tab === 'server' ? (
        <Loader label="Loading health…" />
      ) : loading && tab === 'devices' && !androidTv && devicesSub === 'configs' ? (
        <Loader label="Loading devices…" />
      ) : (
        <Reveal
          key={tab === 'devices' ? devicesSub : serverSub}
          className="tab-panel settings-health-embed__body"
        >
          {tab === 'devices' ? devicesBody : serverBody}
        </Reveal>
      )}

      {restartTarget ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Restart {restartTarget.label}?</h3>
            <p>
              Container <code>{restartTarget.container}</code> will restart. Dependent services may
              briefly fail health checks.
            </p>
            <div className="row">
              <Button variant="danger" disabled={busy} onClick={() => void confirmRestart()}>
                {busy ? 'Restarting…' : 'Yes, restart'}
              </Button>
              <Button disabled={busy} onClick={() => setRestartTarget(null)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {rebootOpen ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Reboot NAS?</h3>
            <p>Type REBOOT to confirm a full host reboot in about one minute.</p>
            <input
              className="cork-input"
              value={rebootConfirm}
              onChange={(e) => setRebootConfirm(e.target.value)}
              placeholder="REBOOT"
              autoComplete="off"
            />
            <div className="row" style={{ marginTop: 8 }}>
              <Button
                variant="danger"
                disabled={busy || rebootConfirm.trim().toUpperCase() !== 'REBOOT'}
                onClick={() => void confirmNasReboot()}
              >
                {busy ? 'Scheduling…' : 'Reboot NAS'}
              </Button>
              <Button
                disabled={busy}
                onClick={() => {
                  setRebootOpen(false);
                  setRebootConfirm('');
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
