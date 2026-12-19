import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Loader from './Loader';
import ScrollJumpPane from './ScrollJumpPane';
import { afterSelectionTransition } from '../lib/interactionPriority';
import {
  parseManualSeasonEpisode,
  tmdbSeasonUrls,
  useSeasonEpisodeLists,
} from '../lib/episodePicker';

type Props = {
  tmdbId: number;
  title: string;
  initialSeason?: number | null;
  initialEpisode?: number | null;
  busy?: boolean;
  onClose: () => void;
  onSelect: (progress: { seasonNumber: number; episodeNumber: number }) => void;
};

/**
 * NP Correct season/episode picker — TMDB by id (no Up Next row required).
 * Portaled to document.body so play/pause + seek stay under the modal
 * (NP page is a fixed stacking context above shell chrome).
 * Chrome opens immediately; seasons/episodes load after the open transition.
 */
export default function NowPlayingEpisodePicker({
  tmdbId,
  title,
  initialSeason,
  initialEpisode,
  busy,
  onClose,
  onSelect,
}: Props) {
  const [mounted, setMounted] = useState(false);
  const [ready, setReady] = useState(false);
  const [manualSeason, setManualSeason] = useState(String(initialSeason || 1));
  const [manualEpisode, setManualEpisode] = useState(String(initialEpisode || 1));

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => afterSelectionTransition(() => setReady(true)), []);

  const {
    seasons,
    seasonNumber,
    setSeasonNumber,
    episodes,
    loadingSeasons,
    loadingEps,
    error,
    setError,
    useManualForm,
    setUseManualForm,
  } = useSeasonEpisodeLists({
    enabled: ready,
    seasonsUrl: tmdbSeasonUrls(tmdbId).seasons,
    episodesUrlFor: (s) => tmdbSeasonUrls(tmdbId).episodes(s),
    initialSeason: initialSeason,
  });

  const confirmManual = () => {
    const parsed = parseManualSeasonEpisode(manualSeason, manualEpisode);
    if (!parsed) {
      setError('Enter valid season and episode numbers');
      return;
    }
    onSelect(parsed);
  };

  if (!mounted) return null;

  return createPortal(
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
              <span className="episode-picker__show">{title}</span>
              <span className="episode-picker__hint">Choose episode</span>
            </div>
            <button type="button" className="episode-picker__close" onClick={onClose} aria-label="Close">
              ✕
            </button>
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
              {!ready || loadingSeasons || loadingEps ? (
                <Loader label="Loading…" />
              ) : (
                <div className="episode-picker__list">
                  {episodes.map((ep) => (
                    <div key={ep.episodeNumber} className="episode-picker__ep">
                      <div className="episode-picker__ep-main" title={ep.name || undefined}>
                        <strong>
                          E{ep.episodeNumber}
                          {ep.name ? ` · ${ep.name}` : ''}
                          {initialSeason === seasonNumber && initialEpisode === ep.episodeNumber
                            ? ' · now'
                            : ''}
                        </strong>
                      </div>
                      <div className="episode-picker__ep-actions">
                        <button
                          type="button"
                          className="episode-picker__ep-btn episode-picker__ep-btn--play"
                          disabled={busy || !seasonNumber}
                          onClick={() =>
                            seasonNumber &&
                            onSelect({ seasonNumber, episodeNumber: ep.episodeNumber })
                          }
                        >
                          Set
                        </button>
                      </div>
                    </div>
                  ))}
                  {!episodes.length ? <p className="muted">No episodes listed.</p> : null}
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
                className="episode-picker__foot-btn episode-picker__foot-btn--play"
                disabled={busy}
                onClick={confirmManual}
              >
                Save
              </button>
              {seasons.length ? (
                <button
                  type="button"
                  className="episode-picker__foot-btn"
                  onClick={() => setUseManualForm(false)}
                >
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
    </div>,
    document.body,
  );
}
