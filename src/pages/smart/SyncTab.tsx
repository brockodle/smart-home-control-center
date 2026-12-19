import { useCallback, useEffect, useState } from 'react';
import Button from '../../components/Button';
import Loader from '../../components/Loader';
import { api } from '../../lib/api';
import { useMountAfterInteraction, usePageEnterGate } from '../../lib/interactionPriority';
import { appPath } from '../../lib/trailingSlash';
import { useNavigate } from 'react-router-dom';

type SyncTarget = {
  entityId: string;
  label: string;
  position: number | null;
  driftSec: number | null;
  state: string | null;
};

type SyncSession = {
  id: string;
  activity: string;
  areaLabels: string[];
  leaderEntityId: string;
  startedAt: string;
  lastSyncAt: string | null;
  contentRef: { kind: string; title?: string; videoId?: string };
};

export default function SyncTab() {
  const navigate = useNavigate();
  const pageReady = usePageEnterGate();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [session, setSession] = useState<SyncSession | null>(null);
  const [targets, setTargets] = useState<SyncTarget[]>([]);

  const refresh = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const data = await api<{ session: SyncSession | null; targets: SyncTarget[] }>(
        '/api/relax/sync/active'
      );
      setSession(data.session);
      setTargets(data.targets || []);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (initial) setLoading(false);
    }
  }, []);

  useMountAfterInteraction(() => {
    void refresh(true);
  });

  useEffect(() => {
    if (!pageReady) return;
    const id = setInterval(() => void refresh(false), session ? 5000 : 12000);
    return () => clearInterval(id);
  }, [pageReady, session, refresh]);

  const resync = async () => {
    setBusy(true);
    try {
      const data = await api<{ session: SyncSession | null; targets: SyncTarget[] }>(
        '/api/relax/sync/resync',
        { method: 'POST' }
      );
      setSession(data.session);
      setTargets(data.targets || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stopAll = async () => {
    setBusy(true);
    try {
      await api('/api/relax/sync/active', { method: 'DELETE' });
      setSession(null);
      setTargets([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Loader label="Loading sync session…" />;

  if (!session) {
    return (
      <div className="sync-tab sync-tab--empty">
        {error ? <p className="error">{error}</p> : null}
        <p className="muted">No active relax sync session.</p>
        <Button variant="gold" onClick={() => navigate(appPath('/smart/automation/automations'))}>
          Start a Relax session
        </Button>
      </div>
    );
  }

  const mediaTitle =
    session.contentRef.kind === 'youtube'
      ? session.contentRef.title || session.contentRef.videoId
      : 'Audiobook';

  return (
    <div className="sync-tab">
      {error ? <p className="error">{error}</p> : null}
      <div className="sync-tab__header">
        <div>
          <strong>{mediaTitle}</strong>
          <p className="muted">
            {session.areaLabels.join(', ')} · leader{' '}
            {session.leaderEntityId.replace('media_player.', '')}
          </p>
        </div>
        <div className="row">
          <Button size="small" disabled={busy} onClick={() => void resync()}>
            Re-sync now
          </Button>
          <Button size="small" variant="danger" disabled={busy} onClick={() => void stopAll()}>
            Stop all
          </Button>
        </div>
      </div>
      <ul className="sync-tab__targets">
        {targets.map((t) => (
          <li key={t.entityId} className="sync-tab__target">
            <div className="sync-tab__target-head">
              <span>{t.label}</span>
              <span className="muted">{t.state || '—'}</span>
            </div>
            <div className="sync-tab__bar-wrap">
              <div
                className="sync-tab__bar"
                style={{
                  width: `${Math.min(100, Math.max(0, (t.position || 0) / 600) * 100)}%`,
                }}
              />
            </div>
            <div className="sync-tab__meta muted">
              {t.position != null ? `${Math.round(t.position)}s` : '—'}
              {t.driftSec != null && Math.abs(t.driftSec) > 0.5
                ? ` · drift ${t.driftSec > 0 ? '+' : ''}${t.driftSec.toFixed(1)}s`
                : ''}
              {t.entityId === session.leaderEntityId ? ' · leader' : ''}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
