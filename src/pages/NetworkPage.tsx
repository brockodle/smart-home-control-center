import { useEffect, useState } from 'react';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Loader from '../components/Loader';
import Reveal from '../components/Reveal';
import { api } from '../lib/api';
import { useMountAfterInteraction } from '../lib/interactionPriority';
import type { ServicesConfig } from '../lib/types';

const REBOOT_COUNTDOWN_SEC = 120;

type NetworkPageProps = {
  /** Settings umbrella: render body only (no Panel). */
  embedded?: boolean;
};

export default function NetworkPage({ embedded = false }: NetworkPageProps) {
  const [status, setStatus] = useState<{
    ok: boolean;
    configured: boolean;
    authenticated?: boolean;
    authError?: string;
    error?: string;
  } | null>(null);
  const [fallback, setFallback] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speedBusy, setSpeedBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [speedMsg, setSpeedMsg] = useState('');
  const [error, setError] = useState('');
  const [countdown, setCountdown] = useState<number | null>(null);
  const [lastRebootAt, setLastRebootAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const cfg = await api<ServicesConfig>('/api/health/config');
      setFallback(cfg.urls?.deco || '');
      if (cfg.modules && !cfg.modules.deco) {
        setStatus({ ok: false, configured: false });
        setError('');
        return;
      }
      setStatus(await api('/api/deco/status'));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (initial) setLoading(false);
    }
  };

  useMountAfterInteraction(() => {
    void refresh(true);
  });

  useEffect(() => {
    if (countdown == null) return;
    if (countdown <= 0) {
      setCountdown(null);
      refresh();
      return;
    }
    const id = setTimeout(() => setCountdown((c) => (c == null ? null : c - 1)), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  const reboot = async () => {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await api<{ ok: boolean; data?: { message?: string } }>('/api/deco/reboot', {
        method: 'POST',
        body: JSON.stringify({ confirm: true }),
      });
      setMessage(result.data?.message || 'Reboot requested');
      setLastRebootAt(new Date().toLocaleTimeString());
      setConfirmOpen(false);
      setCountdown(REBOOT_COUNTDOWN_SEC);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runSpeedTest = async () => {
    setSpeedBusy(true);
    setSpeedMsg('Running speed test…');
    try {
      const result = await api<{
        provider: string;
        downloadMbps: number | null;
        uploadMbps: number | null;
        pingMs: number | null;
      }>('/api/deco/speedtest', { method: 'POST' });
      const parts = [
        result.provider,
        result.downloadMbps != null ? `↓ ${result.downloadMbps.toFixed(1)} Mbps` : null,
        result.uploadMbps != null ? `↑ ${result.uploadMbps.toFixed(1)} Mbps` : null,
        result.pingMs != null ? `ping ${result.pingMs.toFixed(0)} ms` : null,
      ].filter(Boolean);
      setSpeedMsg(parts.join(' · '));
    } catch (err) {
      setSpeedMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSpeedBusy(false);
    }
  };

  const body = (
    <>
      {error ? <p className="error">{error}</p> : null}
      {message ? <p className="muted">{message}</p> : null}
      {loading && !status ? (
        <Loader label="Loading Wi‑Fi…" />
      ) : (
      <Reveal className="stack">
        <div className="status-card">
          <div className="status-card__name">
            <span className={`dot ${status?.ok ? 'dot--ok' : 'dot--bad'}`} />
            Deco mesh
          </div>
          <div className="status-card__meta">
            {status?.configured
              ? status.ok
                ? status.authenticated
                  ? 'Admin reachable · login OK'
                  : `Admin reachable · login failed (${status.authError || 'check password'})`
                : status.error || 'Unreachable'
              : 'Set DECO_PASSWORD in .env'}
            {lastRebootAt ? ` · Last reboot request ${lastRebootAt}` : ''}
          </div>
        </div>

        <div className="status-card">
          <div className="status-card__name">Speed test</div>
          <div className="status-card__meta">{speedMsg || 'Measure download from this panel'}</div>
          <div className="row status-card__actions">
            <Button size="small" variant="gold" disabled={speedBusy} onClick={runSpeedTest}>
              {speedBusy ? 'Testing…' : 'Run speed test'}
            </Button>
          </div>
        </div>

        {countdown != null ? (
          <div className="status-card status-card--danger-pulse">
            <div className="status-card__name">Wi‑Fi may be dropping…</div>
            <div className="status-card__meta">
              Waiting for mesh to come back (~{countdown}s). This panel is on Wi‑Fi too.
            </div>
          </div>
        ) : (
          <Button variant="danger" disabled={!status?.configured || busy} onClick={() => setConfirmOpen(true)}>
            Reboot Deco network
          </Button>
        )}

        <p className="muted">Reboot briefly drops Wi‑Fi and internet for the whole house.</p>
      </Reveal>
      )}

      {confirmOpen ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Reboot Deco?</h3>
            <p>All devices on the mesh will lose connection for a few minutes.</p>
            <div className="row">
              <Button variant="danger" disabled={busy} onClick={reboot}>
                {busy ? 'Rebooting…' : 'Yes, reboot'}
              </Button>
              <Button disabled={busy} onClick={() => setConfirmOpen(false)}>Cancel</Button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );

  if (embedded) {
    return (
      <div className="settings-network-embed">
        <div className="chrome-toolbar settings-subnav">
          <div className="chrome-toolbar__tabs subtabs row">
            <span className="settings-subnav__label muted">Network</span>
          </div>
          <div className="chrome-toolbar__trailing row">
            <Button size="small" onClick={() => refresh(false)}>
              Refresh
            </Button>
          </div>
        </div>
        {body}
      </div>
    );
  }

  return (
    <Panel title="Wi‑Fi" fallbackUrl={fallback} fallbackLabel="Open Deco" actions={<Button size="small" onClick={() => refresh(false)}>Refresh</Button>}>
      {body}
    </Panel>
  );
}
