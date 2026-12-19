import { formatMediaTime } from '../lib/nowPlaying';
import type { JellyfinCastPlaylist } from '../lib/nowPlaying';

type Props = {
  playlist: JellyfinCastPlaylist;
  onSelectTrack?: (index: number) => void;
  busy?: boolean;
  compact?: boolean;
};

export default function NowPlayingPlaylist({ playlist, onSelectTrack, busy, compact }: Props) {
  const label = playlist.albumTitle?.trim() || 'Playlist';
  return (
    <div
      className={`now-playing-playlist${compact ? ' now-playing-playlist--compact' : ''}`}
      aria-label={`${label}, ${playlist.trackCount} tracks`}
    >
      <div className="now-playing-playlist__head">
        <strong className="now-playing-playlist__title">{label}</strong>
        <span className="muted now-playing-playlist__count">
          {playlist.index + 1}/{playlist.trackCount}
        </span>
      </div>
      <ol className="now-playing-playlist__list">
        {playlist.tracks.map((track, i) => {
          const current = i === playlist.index;
          const past = i < playlist.index;
          return (
            <li key={track.itemId || `${track.title}-${i}`}>
              <button
                type="button"
                className={`now-playing-playlist__row${
                  current ? ' now-playing-playlist__row--current' : ''
                }${past ? ' now-playing-playlist__row--past' : ''}`}
                disabled={busy || !onSelectTrack || current}
                onClick={() => onSelectTrack?.(i)}
              >
                <span className="now-playing-playlist__num" aria-hidden>
                  {current ? '▶' : i + 1}
                </span>
                <span className="now-playing-playlist__meta">
                  <span className="now-playing-playlist__track">{track.title}</span>
                  {track.artist ? (
                    <span className="muted now-playing-playlist__artist">{track.artist}</span>
                  ) : null}
                </span>
                {track.durationSec && track.durationSec > 0 ? (
                  <span className="muted now-playing-playlist__dur">
                    {formatMediaTime(track.durationSec)}
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
