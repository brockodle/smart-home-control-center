import { useEffect, useState } from 'react';
import Button from './Button';
import { api } from '../lib/api';

export type DisplayAwakeMode = 'auto' | 'on' | 'off';

type DisplayAwakeState = {
  mode: DisplayAwakeMode;
  inhibited?: boolean;
};

const MODES: { id: DisplayAwakeMode; label: string; hint: string }[] = [
  { id: 'auto', label: 'Auto', hint: 'Stay awake while Now Playing is active' },
  { id: 'on', label: 'On', hint: 'Never blank the kiosk display' },
  { id: 'off', label: 'Off', hint: 'Allow normal screensaver / DPMS' },
];

export default function DisplayAwakeControl({
  playing = false,
}: {
  /** Current NP activity — used so PUT can apply immediately. */
  playing?: boolean;
}) {
  const [state, setState] = useState<DisplayAwakeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const refresh = async () => {
    try {
      setState(await api<DisplayAwakeState>('/api/kiosk/display-awake'));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const setMode = async (mode: DisplayAwakeMode) => {
    setBusy(true);
    setError('');
    try {
      const next = await api<DisplayAwakeState>('/api/kiosk/display-awake', {
        method: 'PUT',
        body: JSON.stringify({ mode, playing }),
      });
      setState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const mode = state?.mode ?? 'auto';

  return (
    <div className="status-card">
      <div className="status-card__name">Keep display awake</div>
      <div className="status-card__meta">
        {MODES.find((m) => m.id === mode)?.hint || ''}
        {state?.inhibited ? ' · blanking inhibited now' : ''}
      </div>
      <div className="row status-card__actions" role="group" aria-label="Display awake mode">
        {MODES.map((m) => (
          <Button
            key={m.id}
            size="small"
            variant={mode === m.id ? 'gold' : 'default'}
            disabled={busy}
            onClick={() => void setMode(m.id)}
          >
            {m.label}
          </Button>
        ))}
      </div>
      {error ? <p className="error">{error}</p> : null}
    </div>
  );
}
