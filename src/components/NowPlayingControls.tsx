import { useEffect, useRef } from 'react';
import Button from './Button';
import { PlayPauseIcon, StopIcon } from './MediaIcons';
import {
  formatEpisodeCode,
  formatMediaTime,
  haSeasonEpisode,
  isMediaPlayingUi,
  mediaDisplaySubtitle,
  mediaDisplayTitle,
  trustedMeta,
  castLooksLikeAudiobook,
  mediaDeviceLabel,
  type HaMediaEntity,
  type NowPlayingCapabilities,
  type NowPlayingMeta,
} from '../lib/nowPlaying';

export {
  nowPlayingArtFrame,
  nowPlayingArtFrameClass,
  nowPlayingArtUrl,
  nowPlayingBackdropUrl,
} from '../lib/nowPlayingArt';

/** Prefer enriched book/video title over cast chapter numbers / opaque ids.
 * Music with a hub album queue keeps the track title as the headline. */
export function nowPlayingHeadline(
  entity: HaMediaEntity,
  meta: NowPlayingMeta | null | undefined,
  opts?: { preferCastTitle?: boolean }
): string {
  const enrich = trustedMeta(meta);
  const castTitle = mediaDisplayTitle(entity);
  if (opts?.preferCastTitle && castTitle) return castTitle;
  if (enrich?.type === 'audiobook' && enrich.title) return enrich.title;
  // Album enrich is secondary — track name from cast is clearer while queued.
  if (enrich?.type === 'music' && enrich.title && !castTitle) return enrich.title;
  if (enrich?.type === 'youtube' && enrich.title) return enrich.title;
  if (enrich?.source === 'override' && enrich.title) return enrich.title;
  return castTitle;
}

/** Compact secondary line for mini/peek chips. */
export function nowPlayingMiniSub(
  entity: HaMediaEntity,
  meta: NowPlayingMeta | null | undefined
): string {
  const enrich = trustedMeta(meta);
  if (enrich?.type === 'audiobook') {
    return (
      enrich.episodeName ||
      enrich.artist ||
      mediaDisplaySubtitle(entity)
    );
  }
  if (enrich?.type === 'music' && enrich.artist) return enrich.artist;
  if (enrich?.type === 'youtube' && enrich.artist) return enrich.artist;
  return mediaDisplaySubtitle(entity);
}

type SeekProps = {
  position: number;
  duration: number;
  seekable: boolean;
  onSeek: (ratio: number) => void;
  className?: string;
  playing?: boolean;
};

export function NowPlayingSeekBar({
  position,
  duration,
  seekable,
  onSeek,
  className = '',
  playing = false,
}: SeekProps) {
  const fillRef = useRef<HTMLDivElement>(null);
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const baseRef = useRef(position);
  const atRef = useRef(typeof performance !== 'undefined' ? performance.now() : 0);
  const durationRef = useRef(duration);

  durationRef.current = duration;

  const paint = (sec: number) => {
    const dur = durationRef.current;
    const clamped = dur > 0 ? Math.max(0, Math.min(dur, sec)) : 0;
    const ratio = dur > 0 ? clamped / dur : 0;
    if (fillRef.current) {
      fillRef.current.style.transform = `scaleX(${ratio})`;
    }
    if (elapsedRef.current) {
      elapsedRef.current.textContent = formatMediaTime(clamped);
    }
  };

  useEffect(() => {
    if (playing) {
      const painted = baseRef.current + (performance.now() - atRef.current) / 1000;
      // Ignore poll noise that would rewind a smoothly advancing playhead.
      if (Math.abs(position - painted) <= 0.5) return;
    }
    baseRef.current = position;
    atRef.current = performance.now();
    // Always paint on pause / seek sync so the bar freezes immediately.
    paint(position);
  }, [position, playing]);

  useEffect(() => {
    if (!playing || duration <= 0) {
      paint(baseRef.current);
      return;
    }
    let raf = 0;
    const loop = (now: number) => {
      const elapsed = (now - atRef.current) / 1000;
      paint(baseRef.current + elapsed);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration]);

  if (duration <= 0) return null;

  return (
    <div className={`now-playing-seek${className ? ` ${className}` : ''}`}>
      <div className="media-progress__times">
        <span ref={elapsedRef}>{formatMediaTime(position)}</span>
        <span>{formatMediaTime(duration)}</span>
      </div>
      <button
        type="button"
        className="media-progress__bar now-playing-seek__bar"
        disabled={!seekable}
        aria-label="Seek"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          const next = ratio * duration;
          baseRef.current = next;
          atRef.current = performance.now();
          paint(next);
          onSeek(ratio);
        }}
      >
        <div
          ref={fillRef}
          className="media-progress__fill"
          style={{ transform: `scaleX(${Math.min(1, position / duration)})` }}
        />
      </button>
    </div>
  );
}

type TransportProps = {
  entity: HaMediaEntity;
  caps: NowPlayingCapabilities;
  call: (service: string, extra?: Record<string, unknown>) => Promise<void>;
  compact?: boolean;
};

export function NowPlayingTransport({ entity, caps, call, compact }: TransportProps) {
  const playing = isMediaPlayingUi(entity.state);
  const size = compact ? 'small' : 'small';
  const canStop = caps.stop || caps.playPause;
  return (
    <div className="now-playing-transport row">
      {caps.previous ? (
        <Button size={size} onClick={() => void call('media_previous_track')} aria-label="Previous">
          Prev
        </Button>
      ) : null}
      {caps.playPause ? (
        <Button
          size={size}
          variant="gold"
          className="btn--icon"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={() => void call('media_play_pause')}
        >
          <PlayPauseIcon playing={playing} />
        </Button>
      ) : null}
      {canStop ? (
        <Button
          size={size}
          className="btn--icon"
          aria-label="Stop and disconnect"
          title="Stop and disconnect"
          onClick={() => void call('media_stop')}
        >
          <StopIcon />
        </Button>
      ) : null}
      {caps.next ? (
        <Button size={size} onClick={() => void call('media_next_track')} aria-label="Next">
          Next
        </Button>
      ) : null}
    </div>
  );
}

type VolumeProps = {
  entity: HaMediaEntity;
  caps: NowPlayingCapabilities;
  call: (service: string, extra?: Record<string, unknown>) => Promise<void>;
};

export function NowPlayingVolume({ entity, caps, call }: VolumeProps) {
  if (!caps.volume && !caps.mute) return null;
  const attrs = entity.attributes;
  const vol =
    typeof attrs?.volume_level === 'number' ? Math.round(attrs.volume_level * 100) : null;
  return (
    <div className="now-playing-volume row">
      {caps.volume ? (
        <>
          <Button
            size="small"
            onClick={() =>
              void call('volume_set', {
                volume_level: Math.max(0, (attrs?.volume_level ?? 0.5) - 0.05),
              })
            }
          >
            Vol −
          </Button>
          <span className="muted">{vol != null ? `${vol}%` : 'Vol'}</span>
          <Button
            size="small"
            onClick={() =>
              void call('volume_set', {
                volume_level: Math.min(1, (attrs?.volume_level ?? 0.5) + 0.05),
              })
            }
          >
            Vol +
          </Button>
        </>
      ) : null}
      {caps.mute ? (
        <Button
          size="small"
          onClick={() =>
            void call('volume_mute', {
              is_volume_muted: !attrs?.is_volume_muted,
            })
          }
        >
          {attrs?.is_volume_muted ? 'Unmute' : 'Mute'}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Cast title always drives the headline. TMDB only adds overview / year / genres /
 * episode extras when the match is confident — otherwise pure cast metadata.
 */
export function nowPlayingDetailLines(
  entity: HaMediaEntity,
  meta: NowPlayingMeta | null,
  displayTitle: string,
  displaySub: string,
  opts?: { albumTitle?: string | null }
): {
  headline: string;
  episodeLine: string;
  appLine: string;
  metaLine: string;
  overview: string;
} {
  const attrs = entity.attributes;
  const enrich = trustedMeta(meta);
  const ha = haSeasonEpisode(attrs);
  const season = enrich?.seasonNumber ?? ha.season;
  const episode = enrich?.episodeNumber ?? ha.episode;
  const epCode = formatEpisodeCode(season, episode);
  const episodeName = enrich?.episodeName || '';

  // Audiobooks / YouTube / music: prefer enriched title over cast chapter / opaque ids.
  const audiobook = enrich?.type === 'audiobook';
  const music = looksLikeMusicCast(entity, meta);
  const headline = nowPlayingHeadline(entity, meta, {
    preferCastTitle: music,
  });
  const castTitle = displayTitle;
  const albumName =
    (opts?.albumTitle || '').trim() ||
    (attrs?.media_album_name || '').trim() ||
    (enrich?.type === 'music' ? enrich.title || '' : '');

  // Never surface a stale TV series label when cast is clearly music.
  const seriesLabel = music
    ? ''
    : attrs?.media_series_title && attrs.media_series_title !== headline
      ? attrs.media_series_title
      : enrich?.type === 'tv' && enrich.title && enrich.title !== headline
        ? enrich.title
        : '';
  const chapterLine =
    audiobook && enrich.episodeName
      ? enrich.episodeName
      : audiobook && /^\d{1,4}$/.test(castTitle.trim())
        ? `Chapter ${castTitle.trim()}`
        : '';
  const albumLine =
    music && albumName && albumName !== headline ? albumName : '';
  const game = enrich?.type === 'game';
  // Game detail parity with Home Cinema: platforms (subtitle) + companies (tagline).
  const gamePlatforms =
    game && displaySub && displaySub !== headline ? displaySub : '';
  const gameCompanies = game ? (enrich.tagline || '').trim() : '';
  const episodeLine = [
    seriesLabel,
    audiobook || music || game ? '' : epCode,
    chapterLine,
    albumLine,
    gamePlatforms,
    gameCompanies && gameCompanies !== gamePlatforms ? gameCompanies : '',
    !audiobook && !music && !game && episodeName && episodeName !== headline
      ? episodeName
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const appLine =
    displaySub &&
    displaySub !== headline &&
    displaySub !== attrs?.media_series_title &&
    !game
      ? displaySub
      : '';

  const metaBits = music
    ? [
        (enrich?.type === 'music' ? enrich.artist : '') ||
          attrs?.media_artist ||
          attrs?.media_album_artist ||
          '',
        enrich?.type === 'music' ? enrich.year || '' : '',
        'Music',
      ]
    : enrich
      ? [
          enrich.artist || '',
          enrich.year || '',
          enrich.genres?.slice(0, game ? 3 : 2).join(', ') || '',
          enrich.rating != null ? `${enrich.rating}★` : '',
          enrich.type === 'tv' && !epCode ? 'TV series' : '',
          enrich.type === 'movie' ? 'Movie' : '',
          enrich.type === 'youtube' ? 'YouTube' : '',
          enrich.type === 'audiobook' ? 'Audiobook' : '',
          enrich.type === 'music' ? 'Music' : '',
          enrich.type === 'game' ? 'Game' : '',
        ]
      : [formatAppLabelSafe(attrs?.app_name || attrs?.source), attrs?.media_content_type || ''];

  return {
    headline,
    episodeLine,
    appLine,
    metaLine: metaBits.filter(Boolean).join(' · '),
    overview:
      music || audiobook
        ? ''
        : enrich
          ? (enrich.episodeOverview || enrich.overview || '').trim()
          : '',
  };
}

/** True when cast/enrich clearly looks like music (even if a stale TV match remains). */
export function looksLikeMusicCast(
  entity: HaMediaEntity | null | undefined,
  meta?: NowPlayingMeta | null
): boolean {
  const enrich = trustedMeta(meta);
  const attrs = entity?.attributes;
  const durationSec =
    typeof attrs?.media_duration === 'number' && attrs.media_duration > 0
      ? attrs.media_duration
      : null;
  if (
    castLooksLikeAudiobook({
      appName: attrs?.app_name || attrs?.app_id,
      contentType: attrs?.media_content_type ? String(attrs.media_content_type) : null,
      mediaContentId: attrs?.media_content_id ? String(attrs.media_content_id) : null,
      source: attrs?.source,
      enrichType: enrich?.type,
      title: attrs?.media_title ? String(attrs.media_title) : null,
      artist: attrs?.media_artist
        ? String(attrs.media_artist)
        : attrs?.media_album_artist
          ? String(attrs.media_album_artist)
          : null,
      album: attrs?.media_album_name ? String(attrs.media_album_name) : null,
      durationSec,
      deviceName: entity ? mediaDeviceLabel(entity) : null,
    })
  ) {
    return false;
  }
  if (enrich?.type === 'music') return true;
  if (!attrs) return false;
  if (/^(music|audio)$/i.test(String(attrs.media_content_type || ''))) return true;
  if (/\/Audio\//i.test(String(attrs.media_content_id || ''))) return true;
  if (attrs.media_album_name && (attrs.media_artist || attrs.media_album_artist)) return true;
  return false;
}

function formatAppLabelSafe(raw?: string | null): string {
  if (!raw) return '';
  // Keep package ids readable without importing the full label map here twice —
  // callers already pass displaySub for app when needed.
  if (raw.includes('.') && raw.length > 24) return '';
  return raw;
}
