import { useMemo, useState } from 'react';
import Button from './Button';
import { api } from '../lib/api';
import {
  dedupeSessionsByDeviceFamily,
  JELLYFIN_SYNC_UI_ENABLED,
} from '../lib/jellyfinSyncDevices';
import { useNowPlaying } from '../lib/nowPlaying';

type Props = {
  className?: string;
  compact?: boolean;
};

/** Sync timelines when ≥2 distinct Jellyfin devices share the same NowPlaying item. */
export default function NowPlayingSyncControls({ className, compact }: Props) {
  const { jellyfinSessions, position, refresh } = useNowPlaying();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const syncableSessions = useMemo(() => {
    if (!JELLYFIN_SYNC_UI_ENABLED) return [];
    const counts = new Map<string, typeof jellyfinSessions>();
    for (const s of jellyfinSessions) {
      const id = s.NowPlayingItem?.Id;
      if (!id || !s.Id) continue;
      const list = counts.get(id) || [];
      list.push(s);
      counts.set(id, list);
    }
    for (const list of counts.values()) {
      const unique = dedupeSessionsByDeviceFamily(list);
      if (unique.length >= 2) return unique;
    }
    return [];
  }, [jellyfinSessions]);

  if (!JELLYFIN_SYNC_UI_ENABLED || syncableSessions.length < 2) return null;

  return (
    <div className={className || undefined}>
      <div className="row now-playing-sync" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Button
          size="small"
          disabled={busy}
          onClick={() => {
            void (async () => {
              setBusy(true);
              setMsg('');
              try {
                const itemId = syncableSessions[0]?.NowPlayingItem?.Id;
                // Never ask the server to seek past Rock U — stick seek restarts from 0.
                const rockU = syncableSessions.find((s) => {
                  const n = String(s.DeviceName || s.Client || '').toLowerCase();
                  return n.includes('rock u') || n.includes('streaming stick');
                });
                const rockUSec = rockU
                  ? (Number(rockU.PlayState?.PositionTicks) || 0) / 10_000_000
                  : null;
                const sessionMaxSec = Math.max(
                  0,
                  ...syncableSessions.map(
                    (s) => (Number(s.PlayState?.PositionTicks) || 0) / 10_000_000
                  )
                );
                const targetPositionSec =
                  rockUSec != null
                    ? rockUSec
                    : Math.max(sessionMaxSec, position > 0 ? position : 0);
                const r = await api<{ message?: string }>('/api/jellyfin/sync-play', {
                  method: 'POST',
                  body: JSON.stringify({
                    mode: 'align_only',
                    itemId,
                    autoDetect: true,
                    targetPositionSec: targetPositionSec > 0 ? targetPositionSec : undefined,
                    targets: syncableSessions.map((s) => ({
                      sessionId: s.Id,
                      label: s.DeviceName || s.Client,
                    })),
                  }),
                });
                setMsg(r.message || 'Timelines synced');
                await refresh(false);
              } catch (err) {
                setMsg(err instanceof Error ? err.message : String(err));
              } finally {
                setBusy(false);
              }
            })();
          }}
        >
          {busy ? 'Syncing…' : 'Sync timelines'}
        </Button>
        {!compact ? (
          <span className="muted" style={{ fontSize: '0.85rem' }}>
            {syncableSessions.length} devices on the same title
          </span>
        ) : (
          <span className="muted" style={{ fontSize: '0.8rem' }}>
            {syncableSessions.length} devices
          </span>
        )}
      </div>
      {msg ? (
        <p className="muted" style={{ marginTop: 6, marginBottom: 0, fontSize: '0.85rem' }}>
          {msg}
        </p>
      ) : null}
    </div>
  );
}
