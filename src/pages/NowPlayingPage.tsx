import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import Panel from '../components/Panel';
import Button from '../components/Button';
import Loader from '../components/Loader';
import {
  NowPlayingSeekBar,
  NowPlayingTransport,
  NowPlayingVolume,
  looksLikeMusicCast,
  nowPlayingArtFrameClass,
  nowPlayingArtUrl,
  nowPlayingBackdropUrl,
  nowPlayingDetailLines,
} from '../components/NowPlayingControls';
import NowPlayingArt from '../components/NowPlayingArt';
import NowPlayingCorrectPanel from '../components/NowPlayingCorrectPanel';
import NowPlayingPlaylist from '../components/NowPlayingPlaylist';
import NowPlayingSyncControls from '../components/NowPlayingSyncControls';
import NowPlayingTitle from '../components/NowPlayingTitle';
import ResponsiveImg from '../components/ResponsiveImg';
import { MinimizeIcon } from '../components/MediaIcons';
import KeyboardIcon from '../components/KeyboardIcon';
import { appPath } from '../lib/trailingSlash';
import { proxyMediaUrl } from '../lib/mediaUrl';
import {
  entityPictureUrl,
  formatAppLabel,
  mediaArtCacheKey,
  mediaDeviceLabel,
  mediaDisplaySubtitle,
  mediaDisplayTitle,
  trustedMeta,
  useNowPlaying,
} from '../lib/nowPlaying';
import { useOsk } from '../lib/osk';
import { themeFromNowPlayingVisuals, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import { afterPaintThenIdle, usePageEnterGate, yieldToMain } from '../lib/interactionPriority';
import { useShellTheme } from '../lib/shellTheme';

export default function NowPlayingPage() {
  const navigate = useNavigate();
  const pageReady = usePageEnterGate();
  const { setContentTheme } = useShellTheme();
  const { visible: oskVisible, toggle: toggleOsk, showKeyboard: oskKeyboard } = useOsk();
  const {
    loading,
    error,
    networkAllowed,
    active,
    nowPlaying,
    caps,
    position,
    duration,
    meta,
    castPlaylist,
    skipCastTrack,
    call,
    setSheetOpen,
  } = useNowPlaying();

  const [contentPaneTheme, setContentPaneTheme] = useState<PosterTheme | null>(null);
  const [playlistBusy, setPlaylistBusy] = useState(false);
  const isMusic =
    Boolean(castPlaylist) || looksLikeMusicCast(nowPlaying, meta);
  const enrich = trustedMeta(meta);
  const logoUrl =
    isMusic || enrich?.type === 'audiobook' ? null : enrich?.logoUrl || null;
  const artForTheme = nowPlaying
    ? nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl) ||
      nowPlayingBackdropUrl(nowPlaying, meta, entityPictureUrl)
    : null;

  useEffect(() => {
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let cancelTheme: (() => void) | null = null;
    let preloadTimers: number[] = [];
    const logoSrc = logoUrl ? proxyMediaUrl(logoUrl) || logoUrl : null;
    const artSrc = artForTheme ? proxyMediaUrl(artForTheme) || artForTheme : null;
    if (!pageReady || (!logoSrc && !artSrc)) {
      setContentPaneTheme(null);
      setContentTheme(null);
      return;
    }

    const preload = (url: string | null) =>
      new Promise<void>((resolve) => {
        if (!url) {
          resolve();
          return;
        }
        const img = new Image();
        const done = () => resolve();
        const timer = window.setTimeout(done, 1800);
        preloadTimers.push(timer);
        img.onload = () => {
          window.clearTimeout(timer);
          if (typeof img.decode === 'function') img.decode().then(done, done);
          else done();
        };
        img.onerror = () => {
          window.clearTimeout(timer);
          done();
        };
        img.src = url;
      });

    // Wait for page-enter chrome, then idle, before decode/palette (steps 1–2 then 5).
    cancelIdle = afterPaintThenIdle(() => {
      if (cancelled) return;
      void (async () => {
        try {
          await Promise.all([preload(logoSrc), preload(artSrc)]);
          if (cancelled) return;
          await yieldToMain();
          if (cancelled) return;
          const theme = await themeFromNowPlayingVisuals({ logoUrl: logoSrc, artUrl: artSrc });
          if (cancelled) return;
          cancelTheme = afterPaintThenIdle(() => {
            if (cancelled) return;
            setContentPaneTheme(theme);
            cancelTheme = afterPaintThenIdle(() => {
              if (!cancelled) setContentTheme(theme);
            }, 100);
          }, 120);
        } catch {
          if (cancelled) return;
          setContentPaneTheme(null);
          setContentTheme(null);
        }
      })();
    });

    return () => {
      cancelled = true;
      cancelIdle?.();
      cancelTheme?.();
      for (const t of preloadTimers) window.clearTimeout(t);
    };
  }, [pageReady, logoUrl, artForTheme, setContentTheme]);

  useEffect(() => () => setContentTheme(null), [setContentTheme]);

  const stageStyle = useMemo(
    () => (contentPaneTheme ? (themeToStageCssVars(contentPaneTheme) as CSSProperties) : undefined),
    [contentPaneTheme]
  );

  const minimize = () => {
    setSheetOpen(false);
    if (window.history.length > 1) navigate(-1);
    else navigate('/');
  };

  const headerActions = (
    <>
      {oskKeyboard ? (
        <button
          type="button"
          className={`now-playing-page__osk btn btn--small btn--icon${oskVisible ? ' now-playing-page__osk--open' : ''}`}
          aria-label={oskVisible ? 'Hide keyboard' : 'Show keyboard'}
          aria-pressed={oskVisible}
          onClick={() => toggleOsk()}
        >
          <KeyboardIcon size={16} />
        </button>
      ) : null}
      <button
        type="button"
        className="now-playing-page__minimize btn btn--small btn--icon"
        aria-label="Minimize"
        onClick={minimize}
      >
        <MinimizeIcon />
      </button>
    </>
  );

  if (!networkAllowed) {
    return (
      <Panel title="Now Playing" className="panel--now-playing" flushBody actions={headerActions}>
        <div className="now-playing-page">
          <p className="muted">
            Now Playing is available on your home Wi‑Fi. Remote sessions skip live media controls.
          </p>
          <div className="row now-playing-empty__actions">
            <Button size="small" onClick={() => navigate('/')}>
              Hub
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  if (loading && !nowPlaying) {
    return (
      <Panel title="Now Playing" className="panel--now-playing" flushBody actions={headerActions}>
        <div className="now-playing-page">
          <Loader label="Checking media…" />
        </div>
      </Panel>
    );
  }

  if (!active || !nowPlaying) {
    return (
      <Panel title="Now Playing" className="panel--now-playing" flushBody actions={headerActions}>
        <div className="now-playing-page">
          {error ? <p className="error">{error}</p> : null}
          <p className="muted">Nothing is playing on Rock U or other allowlisted players.</p>
          <div className="row now-playing-empty__actions">
            <Button size="small" onClick={() => navigate('/')}>
              Hub
            </Button>
            <Button size="small" onClick={() => navigate(appPath('/smart/controls'))}>
              Smart Home Media
            </Button>
          </div>
        </div>
      </Panel>
    );
  }

  const attrs = nowPlaying.attributes;
  const title = mediaDisplayTitle(nowPlaying);
  const sub = mediaDisplaySubtitle(nowPlaying);
  const artKey = mediaArtCacheKey(nowPlaying);
  const art = nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl);
  const backdrop = nowPlayingBackdropUrl(nowPlaying, meta, entityPictureUrl);
  const details = nowPlayingDetailLines(nowPlaying, meta, title, sub, {
    albumTitle: castPlaylist?.albumTitle,
  });
  const app = formatAppLabel(attrs?.app_name || attrs?.source);
  const device = mediaDeviceLabel(nowPlaying);

  const seekTo = (ratio: number) => {
    if (!caps.seek || duration <= 0) return;
    void call('media_seek', {
      seek_position: Math.max(0, Math.min(duration, ratio * duration)),
    });
  };

  return (
    <Panel
      title="Now Playing"
      flushBody
      className="panel--now-playing"
      actions={headerActions}
    >
      <div
        className={`now-playing-page${contentPaneTheme ? ' now-playing-page--themed' : ''} ${nowPlayingArtFrameClass(
          'now-playing-page',
          meta,
          { isMusic }
        )}`}
        style={stageStyle}
        data-logo-theme={contentPaneTheme?.surface || undefined}
      >
        <div className="now-playing-page__backdrop" aria-hidden>
          {backdrop ? (
            <ResponsiveImg
              key={artKey}
              src={backdrop}
              widths={[480, 720, 800]}
              sizes="100vw"
              alt=""
              loading="eager"
            />
          ) : null}
        </div>
        <div className="now-playing-page__layout">
          <div className="now-playing-page__art-col">
            <NowPlayingArt
              mediaKey={artKey}
              src={art}
              className="now-playing-page__art"
              placeholderClassName="now-playing-page__art--ph"
              preset="pageArt"
            />
          </div>

          <div className="now-playing-page__side">
            <div className="muted now-playing-page__device">
              {device}
              {app ? ` · ${app}` : ''}
            </div>

            {error ? <p className="error">{error}</p> : null}

            <NowPlayingTitle
              title={details.headline}
              meta={meta}
              as="h1"
              className="now-playing-page__title"
              preferText={isMusic}
            />
            {details.episodeLine ? (
              <p className="now-playing-page__ep">{details.episodeLine}</p>
            ) : null}
            {details.metaLine ? (
              <p className="muted now-playing-page__facts">{details.metaLine}</p>
            ) : null}
            {details.overview ? (
              <p className="now-playing-page__overview">{details.overview}</p>
            ) : null}

            <NowPlayingCorrectPanel />

            {castPlaylist ? (
              <NowPlayingPlaylist
                playlist={castPlaylist}
                busy={playlistBusy}
                onSelectTrack={(index) => {
                  void (async () => {
                    setPlaylistBusy(true);
                    try {
                      await skipCastTrack(index);
                    } finally {
                      setPlaylistBusy(false);
                    }
                  })();
                }}
              />
            ) : null}
          </div>
        </div>

        <div className="now-playing-page__controls">
          <div className="now-playing-page__actions">
            <NowPlayingTransport entity={nowPlaying} caps={caps} call={call} />
            <NowPlayingVolume entity={nowPlaying} caps={caps} call={call} />
          </div>
          {!isMusic ? (
            <NowPlayingSyncControls className="now-playing-page__sync" />
          ) : null}
          <NowPlayingSeekBar
            position={position}
            duration={duration}
            seekable={caps.seek}
            playing={nowPlaying.state === 'playing'}
            onSeek={seekTo}
            className="now-playing-page__seek-wrap"
          />
        </div>
      </div>
    </Panel>
  );
}
