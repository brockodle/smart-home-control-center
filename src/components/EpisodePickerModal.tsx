import { useEffect, useMemo, useState } from 'react';
import Loader from './Loader';
import ProviderIcon from './ProviderIcon';
import ScrollJumpPane from './ScrollJumpPane';
import {
  jellyfinSeasonUrls,
  parseManualSeasonEpisode,
  upNextSeasonUrls,
  useSeasonEpisodeLists,
} from '../lib/episodePicker';
import type { JellyfinLookup, ProviderEntry, UpNextItem } from '../pages/upNextMediaShared';

export default function EpisodePickerModal(props: {
  item: UpNextItem;
  library: JellyfinLookup | null;
  providers: ProviderEntry[];
  busy: boolean;
  onClose: () => void;
  onSelect: (
    progress: { seasonNumber: number; episodeNumber: number },
    playAfter: boolean,
    providerName?: string
  ) => void;
}) {
  const { item, library, providers, busy, onClose, onSelect } = props;
  const tabs = useMemo(() => {
    const list: Array<{
      key: string;
      label: string;
      providerName?: string;
      providerId: number;
      logoUrl?: string | null;
    }> = [];
    if (library?.inLibrary && library.jellyfinId) {
      list.push({
        key: 'jellyfin',
        label: 'Jellyfin',
        providerName: 'Jellyfin',
        providerId: -1,
        logoUrl: null,
      });
    }
    for (const p of providers) {
      list.push({
        key: `p-${p.id}`,
        label: p.name,
        providerName: p.name,
        providerId: p.id,
        logoUrl: p.logoUrl,
      });
    }
    if (!list.length) {
      list.push({ key: 'manual', label: 'Manual', providerId: -2, logoUrl: null });
    }
    return list;
  }, [library, providers]);

  const [tabKey, setTabKey] = useState(tabs[0]?.key || 'manual');
  const [manualSeason, setManualSeason] = useState(String(item.progress?.seasonNumber || item.focus?.seasonNumber || 1));
  const [manualEpisode, setManualEpisode] = useState(
    String(item.progress?.episodeNumber || item.focus?.episodeNumber || 1)
  );

  const activeTab = tabs.find((t) => t.key === tabKey) || tabs[0];

  const urls =
    activeTab?.key === 'jellyfin' && library?.jellyfinId
      ? jellyfinSeasonUrls(library.jellyfinId)
      : item.tmdbId
        ? upNextSeasonUrls(item.id)
        : null;

  const {
    seasons,
    seasonNumber,
    setSeasonNumber,
    episodes,
    loading,
    error,
    setError,
    useManualForm,
    setUseManualForm,
  } = useSeasonEpisodeLists({
    enabled: true,
    seasonsUrl: urls?.seasons ?? null,
    episodesUrlFor: urls ? (s) => urls.episodes(s) : null,
    initialSeason: item.focus?.seasonNumber || item.progress?.seasonNumber || null,
  });

  useEffect(() => {
    if (!tabs.some((t) => t.key === tabKey)) setTabKey(tabs[0]?.key || 'manual');
  }, [tabs, tabKey]);

  const confirmManual = (playAfter: boolean) => {
    const parsed = parseManualSeasonEpisode(manualSeason, manualEpisode);
    if (!parsed) {
      setError('Enter valid season and episode numbers');
      return;
    }
    onSelect(parsed, playAfter, activeTab?.providerName);
  };

  return (
    <div className="modal-backdrop modal-backdrop--fill" role="presentation" onClick={onClose}>
      <div
        className="modal modal--episode-picker episode-picker"
        role="dialog"
        aria-label="Choose episode"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="episode-picker__chrome">
          <div className="episode-picker__titlebar">
            <div className="episode-picker__title">
              <span className="episode-picker__show">{item.title}</span>
              <span className="episode-picker__hint">Choose episode</span>
            </div>
            <button type="button" className="episode-picker__close" onClick={onClose} aria-label="Back to Up Next">
              ✕
            </button>
          </div>

          <div className="episode-picker__services" role="tablist" aria-label="Streaming service">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tabKey === t.key}
                className={`episode-picker__service${tabKey === t.key ? ' episode-picker__service--active' : ''}`}
                title={t.label}
                onClick={() => {
                  setTabKey(t.key);
                  setUseManualForm(false);
                }}
              >
                {t.key === 'manual' ? (
                  <span className="episode-picker__service-text">S/E</span>
                ) : (
                  <ProviderIcon id={t.providerId} name={t.label} logoUrl={t.logoUrl} size={26} />
                )}
              </button>
            ))}
          </div>

          {!useManualForm && seasons.length ? (
            <div className="episode-picker__seasons" role="group" aria-label="Season">
              {seasons.map((s) => (
                <button
                  key={s.seasonNumber}
                  type="button"
                  className={`episode-picker__season${
                    seasonNumber === s.seasonNumber ? ' episode-picker__season--active' : ''
                  }`}
                  onClick={() => setSeasonNumber(s.seasonNumber)}
                >
                  S{s.seasonNumber}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {error ? <p className="error episode-picker__error">{error}</p> : null}

        <div className="episode-picker__body">
          {useManualForm ? (
            <div className="episode-picker__manual">
              <p className="muted">Enter season and episode</p>
              <div className="row">
                <label className="episode-picker__field">
                  S
                  <input
                    className="cork-input cork-input--compact"
                    inputMode="numeric"
                    value={manualSeason}
                    onChange={(e) => setManualSeason(e.target.value)}
                  />
                </label>
                <label className="episode-picker__field">
                  E
                  <input
                    className="cork-input cork-input--compact"
                    inputMode="numeric"
                    value={manualEpisode}
                    onChange={(e) => setManualEpisode(e.target.value)}
                  />
                </label>
              </div>
            </div>
          ) : (
            <ScrollJumpPane className="scroll-jump--modal episode-picker__scroll">
              {loading ? (
                <Loader label="Loading…" />
              ) : (
                <div className="episode-picker__list">
                  {episodes.map((ep) => (
                    <div key={ep.episodeNumber} className="episode-picker__ep">
                      <div className="episode-picker__ep-main" title={ep.name || undefined}>
                        <strong>
                          E{ep.episodeNumber}
                          {ep.name ? ` · ${ep.name}` : ''}
                          {ep.played ? ' ✓' : ''}
                        </strong>
                      </div>
                      <div className="episode-picker__ep-actions">
                        <button
                          type="button"
                          className="episode-picker__ep-btn"
                          disabled={busy || !seasonNumber}
                          onClick={() =>
                            seasonNumber &&
                            onSelect(
                              { seasonNumber, episodeNumber: ep.episodeNumber },
                              false,
                              activeTab?.providerName
                            )
                          }
                        >
                          Next
                        </button>
                        <button
                          type="button"
                          className="episode-picker__ep-btn episode-picker__ep-btn--play"
                          disabled={busy || !seasonNumber}
                          onClick={() =>
                            seasonNumber &&
                            onSelect(
                              { seasonNumber, episodeNumber: ep.episodeNumber },
                              true,
                              activeTab?.providerName
                            )
                          }
                        >
                          Play
                        </button>
                      </div>
                    </div>
                  ))}
                  {!episodes.length && !loading ? (
                    <p className="muted">No episodes listed.</p>
                  ) : null}
                </div>
              )}
            </ScrollJumpPane>
          )}
        </div>

        <div className="episode-picker__foot">
          {useManualForm ? (
            <>
              <button
                type="button"
                className="episode-picker__foot-btn"
                disabled={busy}
                onClick={() => confirmManual(false)}
              >
                Set Next
              </button>
              <button
                type="button"
                className="episode-picker__foot-btn episode-picker__foot-btn--play"
                disabled={busy}
                onClick={() => confirmManual(true)}
              >
                Play
              </button>
              {seasons.length ? (
                <button type="button" className="episode-picker__foot-btn" onClick={() => setUseManualForm(false)}>
                  List
                </button>
              ) : null}
            </>
          ) : (
            <button type="button" className="episode-picker__foot-btn" onClick={() => setUseManualForm(true)}>
              S / E
            </button>
          )}
          <button type="button" className="episode-picker__foot-btn" onClick={onClose}>
            Back
          </button>
        </div>
      </div>
    </div>
  );
}
