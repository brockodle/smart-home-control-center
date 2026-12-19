import { useCallback, useEffect, useMemo, useState } from 'react';
import Button from './Button';
import WizardModal from './WizardModal';
import { api } from '../lib/api';
import { afterSelectionTransition } from '../lib/interactionPriority';
import type { RelaxActivityId } from '../lib/types';

type ScopeArea = {
  id: string;
  name: string;
  mediaPlayerCount: number;
  lightCount: number;
};

type ScopeFloor = {
  id: string;
  label: string;
  areaIds: string[];
};

type RelaxPreset = {
  id: RelaxActivityId;
  label: string;
  description: string;
  requiresVideo?: boolean;
};

type YtHit = {
  id: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string | null;
};

type AbsItem = { id: string; title: string; author: string };

type Props = {
  onClose: () => void;
  onStarted?: () => void;
};

type ScopeMode = 'area' | 'floor';

export default function RelaxWizard({ onClose, onStarted }: Props) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [areas, setAreas] = useState<ScopeArea[]>([]);
  const [floors, setFloors] = useState<ScopeFloor[]>([]);
  const [presets, setPresets] = useState<RelaxPreset[]>([]);
  const [scopeMode, setScopeMode] = useState<ScopeMode>('area');
  const [selectedAreas, setSelectedAreas] = useState<string[]>([]);
  const [selectedFloors, setSelectedFloors] = useState<string[]>([]);
  const [activity, setActivity] = useState<RelaxActivityId | ''>('');
  const [ytHits, setYtHits] = useState<YtHit[]>([]);
  const [ytPick, setYtPick] = useState<YtHit | null>(null);
  const [ytSearch, setYtSearch] = useState('');
  const [mediaLoading, setMediaLoading] = useState(false);
  const [absItems, setAbsItems] = useState<AbsItem[]>([]);
  const [absPick, setAbsPick] = useState<AbsItem | null>(null);
  const [gateReady, setGateReady] = useState(false);

  useEffect(() => {
    return afterSelectionTransition(() => setGateReady(true));
  }, []);

  useEffect(() => {
    if (!gateReady) return;
    void (async () => {
      try {
        const [scope, presetRes] = await Promise.all([
          api<{ areas: ScopeArea[]; floors: ScopeFloor[] }>('/api/relax/scope'),
          api<{ presets: RelaxPreset[] }>('/api/relax/presets'),
        ]);
        setAreas(scope.areas || []);
        setFloors(scope.floors || []);
        setPresets(presetRes.presets || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [gateReady]);

  const hasVideoInScope = useMemo(() => {
    if (scopeMode === 'floor') {
      const ids = new Set<string>();
      for (const f of floors.filter((fl) => selectedFloors.includes(fl.id))) {
        for (const id of f.areaIds) ids.add(id);
      }
      return areas.some((a) => ids.has(a.id) && a.mediaPlayerCount > 0);
    }
    return areas
      .filter((a) => selectedAreas.includes(a.id))
      .some((a) => a.mediaPlayerCount > 0);
  }, [areas, floors, scopeMode, selectedAreas, selectedFloors]);

  const visiblePresets = useMemo(
    () =>
      presets.filter((p) => {
        if (p.id === 'audiobook') return true;
        if (p.requiresVideo && !hasVideoInScope) return false;
        return true;
      }),
    [presets, hasVideoInScope]
  );

  const loadActivityMedia = useCallback(async (act: RelaxActivityId) => {
    setError('');
    setYtHits([]);
    setYtPick(null);
    setYtSearch('');
    setAbsPick(null);
    if (act === 'audiobook') {
      setMediaLoading(true);
      try {
        const r = await api<{ items: AbsItem[] }>('/api/relax/audiobooks/in-progress');
        setAbsItems(r.items || []);
      } finally {
        setMediaLoading(false);
      }
      return;
    }
    setMediaLoading(true);
    try {
      const r = await api<{ results: YtHit[] }>(
        `/api/relax/presets/${encodeURIComponent(act)}/search`
      );
      setYtHits(r.results || []);
    } finally {
      setMediaLoading(false);
    }
  }, []);

  const runYtSearch = useCallback(async (query: string) => {
    const q = query.trim();
    if (!q || !activity || activity === 'audiobook') return;
    setError('');
    setYtPick(null);
    setMediaLoading(true);
    try {
      const r = await api<{ results: YtHit[] }>(
        `/api/relax/presets/${encodeURIComponent(activity)}/search?q=${encodeURIComponent(q)}`
      );
      setYtHits(r.results || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMediaLoading(false);
    }
  }, [activity]);

  const toggleArea = (id: string) => {
    setSelectedAreas((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleFloor = (id: string) => {
    setSelectedFloors((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const scopeValid =
    scopeMode === 'area' ? selectedAreas.length > 0 : selectedFloors.length > 0;

  const activityValid =
    activity === 'audiobook' ? Boolean(absPick) : activity ? Boolean(ytPick) : false;

  const scopeSummary = useMemo(() => {
    if (scopeMode === 'floor') {
      return floors
        .filter((f) => selectedFloors.includes(f.id))
        .map((f) => f.label)
        .join(', ');
    }
    return areas
      .filter((a) => selectedAreas.includes(a.id))
      .map((a) => a.name)
      .join(', ');
  }, [areas, floors, scopeMode, selectedAreas, selectedFloors]);

  const activityLabel = presets.find((p) => p.id === activity)?.label || activity;

  const startRelax = async () => {
    if (!activity) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/relax/start', {
        method: 'POST',
        body: JSON.stringify({
          areaIds: scopeMode === 'area' ? selectedAreas : undefined,
          floorIds: scopeMode === 'floor' ? selectedFloors : undefined,
          activity,
          youtubeVideoId: activity === 'audiobook' ? null : ytPick?.id,
          absItemId: activity === 'audiobook' ? absPick?.id : null,
          mediaTitle:
            activity === 'audiobook' ? absPick?.title : ytPick?.title || activityLabel,
        }),
      });
      onStarted?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const stepTitles = ['Where are you?', 'How do you want to relax?', 'Ready to start'];

  return (
    <WizardModal
      title={stepTitles[step] || 'Relax'}
      step={step}
      stepCount={3}
      onClose={onClose}
      onBack={step > 0 ? () => setStep((s) => s - 1) : undefined}
      onNext={
        step < 2
          ? () => {
              if (step === 0 && scopeValid) setStep(1);
              else if (step === 1 && activityValid) setStep(2);
            }
          : () => void startRelax()
      }
      nextLabel={step === 2 ? 'Start Relax' : 'Next'}
      nextDisabled={
        step === 0 ? !scopeValid : step === 1 ? !activityValid : !activityValid
      }
      busy={busy}
    >
      {error ? <p className="error">{error}</p> : null}

      {step === 0 ? (
        <>
          <div className="row wizard-scope-tabs">
            <Button
              size="small"
              variant={scopeMode === 'area' ? 'gold' : 'default'}
              onClick={() => setScopeMode('area')}
            >
              Rooms
            </Button>
            <Button
              size="small"
              variant={scopeMode === 'floor' ? 'gold' : 'default'}
              onClick={() => setScopeMode('floor')}
            >
              Floors
            </Button>
          </div>
          {scopeMode === 'area' ? (
            <div className="wizard-chip-grid">
              {areas.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`wizard-chip${selectedAreas.includes(a.id) ? ' wizard-chip--on' : ''}`}
                  onClick={() => toggleArea(a.id)}
                >
                  <strong>{a.name}</strong>
                  <span>
                    {a.mediaPlayerCount} player{a.mediaPlayerCount === 1 ? '' : 's'} ·{' '}
                    {a.lightCount} light{a.lightCount === 1 ? '' : 's'}
                  </span>
                </button>
              ))}
              {!areas.length ? <p className="muted">No HA areas found.</p> : null}
            </div>
          ) : (
            <div className="wizard-chip-grid">
              {floors.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`wizard-chip${selectedFloors.includes(f.id) ? ' wizard-chip--on' : ''}`}
                  onClick={() => toggleFloor(f.id)}
                >
                  <strong>{f.label}</strong>
                  <span>{f.areaIds.length} room{f.areaIds.length === 1 ? '' : 's'}</span>
                </button>
              ))}
              {!floors.length ? <p className="muted">No floors configured.</p> : null}
            </div>
          )}
        </>
      ) : null}

      {step === 1 ? (
        <>
          <div className="wizard-chip-grid">
            {visiblePresets.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`wizard-chip${activity === p.id ? ' wizard-chip--on' : ''}`}
                onClick={() => {
                  setActivity(p.id);
                  void loadActivityMedia(p.id);
                }}
              >
                <strong>{p.label}</strong>
                <span>{p.description}</span>
              </button>
            ))}
          </div>
          {activity === 'audiobook' ? (
            <div className="wizard-media-section">
              <div className="wizard-media-section__head">
                <h4 className="wizard-media-section__title">In progress</h4>
              </div>
              <div className="wizard-pick-list wizard-pick-list--compact">
                {absItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`wizard-pick${absPick?.id === item.id ? ' wizard-pick--on' : ''}`}
                    onClick={() => setAbsPick(item)}
                  >
                    <strong>{item.title}</strong>
                    <span>{item.author}</span>
                  </button>
                ))}
                {!absItems.length && !mediaLoading ? (
                  <p className="muted">No in-progress audiobooks.</p>
                ) : null}
              </div>
            </div>
          ) : activity ? (
            <div className="wizard-media-section">
              <div className="wizard-media-section__head">
                <h4 className="wizard-media-section__title">Pick a video</h4>
                <form
                  className="wizard-yt-search"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runYtSearch(ytSearch);
                  }}
                >
                  <input
                    className="cork-input cork-input--compact wizard-yt-search__input"
                    value={ytSearch}
                    placeholder="Search YouTube…"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => setYtSearch(e.target.value)}
                  />
                  <Button
                    type="submit"
                    size="small"
                    disabled={mediaLoading || !ytSearch.trim()}
                  >
                    Search
                  </Button>
                </form>
              </div>
              {mediaLoading ? <p className="muted wizard-media-section__status">Loading…</p> : null}
              <div className="wizard-yt-grid" role="listbox" aria-label="YouTube results">
                {ytHits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    role="option"
                    aria-selected={ytPick?.id === hit.id}
                    className={`wizard-yt-card${ytPick?.id === hit.id ? ' wizard-yt-card--on' : ''}`}
                    onClick={() => setYtPick(hit)}
                  >
                    {hit.thumbnailUrl ? (
                      <img className="wizard-yt-card__thumb" src={hit.thumbnailUrl} alt="" />
                    ) : (
                      <div className="wizard-yt-card__thumb wizard-yt-card__thumb--ph" />
                    )}
                    <span className="wizard-yt-card__title">{hit.title}</span>
                    <span className="wizard-yt-card__channel">{hit.channelTitle}</span>
                  </button>
                ))}
              </div>
              {!ytHits.length && !mediaLoading ? (
                <p className="muted wizard-media-section__status">
                  No videos found. Try a YouTube search above.
                </p>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      {step === 2 ? (
        <div className="wizard-summary">
          <p>
            <strong>Location:</strong> {scopeSummary || '—'}
          </p>
          <p>
            <strong>Activity:</strong> {activityLabel}
          </p>
          <p>
            <strong>Media:</strong>{' '}
            {activity === 'audiobook' ? absPick?.title : ytPick?.title || '—'}
          </p>
          <p className="muted">
            Playback will start on all players in scope. Open Automation → Sync to monitor timing.
          </p>
        </div>
      ) : null}
    </WizardModal>
  );
}
