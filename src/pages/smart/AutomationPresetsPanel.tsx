import { useCallback, useEffect, useState } from 'react';
import Button from '../../components/Button';
import Loader from '../../components/Loader';
import { api } from '../../lib/api';
import { useMountAfterInteraction } from '../../lib/interactionPriority';

type AutomationPreset = {
  id: string;
  label: string;
  description: string;
  kind: 'run' | 'wizard';
  enabled: boolean;
  requiresArea?: boolean;
  meta?: Record<string, unknown>;
};

type AutomationArea = {
  id: string;
  name: string;
};

type Props = {
  onOpenRelax: () => void;
};

function runMessage(result: { applied?: boolean; reason?: string; error?: string }): string {
  if (result.applied) return 'Started';
  const reason = result.reason || result.error || '';
  if (reason === 'disabled') return 'Disabled in config';
  if (reason === 'no_ha_token') return 'Home Assistant not configured';
  if (reason === 'no_lights_in_area') return 'No lights in that room';
  if (reason === 'lights_not_exposed_in_ha') {
    return 'Lights are paired in HA but not exposed as controllable entities yet';
  }
  if (reason === 'no_dimmable_lights') return 'No dimmable white lights in that room';
  if (reason === 'only_color_lights') return 'Only color ambient lights in that room';
  if (reason === 'area_required') return 'Pick a room first';
  if (reason === 'no_now_playing') return 'Nothing playing on a configured TV';
  if (reason === 'no_art') return 'No poster art for current playback';
  if (reason === 'no_color_lights') return 'No color-capable lights found';
  return reason || 'Could not run automation';
}

export default function AutomationPresetsPanel({ onOpenRelax }: Props) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [presets, setPresets] = useState<AutomationPreset[]>([]);
  const [areas, setAreas] = useState<AutomationArea[]>([]);
  const [areaByPreset, setAreaByPreset] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusByPreset, setStatusByPreset] = useState<Record<string, string>>({});

  const refresh = useCallback(async (initial = false) => {
    if (initial) setLoading(true);
    try {
      const data = await api<{ presets: AutomationPreset[]; areas: AutomationArea[] }>(
        '/api/automations'
      );
      setPresets(data.presets || []);
      setAreas(data.areas || []);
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
    if (!areas.length) return;
    setAreaByPreset((prev) => {
      const next = { ...prev };
      for (const preset of presets) {
        if (preset.requiresArea && !next[preset.id]) {
          next[preset.id] = areas[0]?.id || '';
        }
      }
      return next;
    });
  }, [areas, presets]);

  const runPreset = async (preset: AutomationPreset) => {
    if (preset.kind === 'wizard') {
      onOpenRelax();
      return;
    }
    const areaId = areaByPreset[preset.id];
    if (preset.requiresArea && !areaId) {
      setStatusByPreset((prev) => ({ ...prev, [preset.id]: 'Pick a room first' }));
      return;
    }
    setBusyId(preset.id);
    setStatusByPreset((prev) => ({ ...prev, [preset.id]: '' }));
    try {
      const result = await api<{ applied: boolean; reason?: string }>(
        `/api/automations/${encodeURIComponent(preset.id)}/run`,
        {
          method: 'POST',
          body: JSON.stringify({ areaId }),
        }
      );
      setStatusByPreset((prev) => ({ ...prev, [preset.id]: runMessage(result) }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusByPreset((prev) => ({ ...prev, [preset.id]: msg }));
    } finally {
      setBusyId(null);
    }
  };

  if (loading) return <Loader label="Loading automations…" />;

  return (
    <div className="automation-presets">
      {error ? <p className="error">{error}</p> : null}
      <ul className="automation-presets__list">
        {presets.map((preset) => {
          const areaId = areaByPreset[preset.id] || '';
          const status = statusByPreset[preset.id];
          const busy = busyId === preset.id;
          return (
            <li key={preset.id} className="automation-presets__card status-card">
              <div className="automation-presets__head">
                <h3 className="automation-presets__title">{preset.label}</h3>
                {!preset.enabled ? <span className="muted">Disabled</span> : null}
              </div>
              <p className="muted automation-presets__desc">{preset.description}</p>
              {preset.requiresArea && preset.enabled ? (
                <label className="automation-presets__area">
                  <span className="automation-presets__area-label">Room</span>
                  <select
                    value={areaId}
                    onChange={(e) =>
                      setAreaByPreset((prev) => ({ ...prev, [preset.id]: e.target.value }))
                    }
                    disabled={!areas.length || busy}
                  >
                    {!areas.length ? <option value="">No rooms found</option> : null}
                    {areas.map((area) => (
                      <option key={area.id} value={area.id}>
                        {area.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="automation-presets__actions">
                <Button
                  size="small"
                  variant="gold"
                  disabled={!preset.enabled || busy || (preset.requiresArea && !areas.length)}
                  onClick={() => void runPreset(preset)}
                >
                  {busy
                    ? 'Running…'
                    : preset.kind === 'wizard'
                      ? 'Open wizard'
                      : 'Run now'}
                </Button>
                {status ? <span className="automation-presets__status muted">{status}</span> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
