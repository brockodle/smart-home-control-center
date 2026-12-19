import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import NowPlayingAddToUpNext from './NowPlayingAddToUpNext';
import NowPlayingArt from './NowPlayingArt';
import NowPlayingSyncControls from './NowPlayingSyncControls';
import NowPlayingTitle from './NowPlayingTitle';
import { MaximizeIcon, MinimizeIcon } from './MediaIcons';
import {
  NowPlayingSeekBar,
  NowPlayingTransport,
  NowPlayingVolume,
  looksLikeMusicCast,
  nowPlayingArtFrameClass,
  nowPlayingArtUrl,
  nowPlayingDetailLines,
  nowPlayingMiniSub,
} from './NowPlayingControls';
import { proxyMediaUrl } from '../lib/mediaUrl';
import { appPath } from '../lib/trailingSlash';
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
import { themeFromNowPlayingVisuals, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import { afterPaintThenIdle, yieldToMain } from '../lib/interactionPriority';

export default function NowPlayingSheet() {
  const navigate = useNavigate();
  const {
    active,
    nowPlaying,
    caps,
    position,
    duration,
    meta,
    castPlaylist,
    sheetOpen,
    setSheetOpen,
    call,
  } = useNowPlaying();

  const [contentPaneTheme, setContentPaneTheme] = useState<PosterTheme | null>(null);
  const isMusic =
    Boolean(castPlaylist) || looksLikeMusicCast(nowPlaying, meta);
  const enrich = trustedMeta(meta);
  const logoUrl =
    isMusic || enrich?.type === 'audiobook' ? null : enrich?.logoUrl || null;
  const artForTheme = nowPlaying
    ? nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl)
    : null;

  useEffect(() => {
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let cancelTheme: (() => void) | null = null;
    const preloadTimers: number[] = [];
    if (!sheetOpen) {
      setContentPaneTheme(null);
      return;
    }
    const logoSrc = logoUrl ? proxyMediaUrl(logoUrl) || logoUrl : null;
    const artSrc = artForTheme ? proxyMediaUrl(artForTheme) || artForTheme : null;
    if (!logoSrc && !artSrc) {
      setContentPaneTheme(null);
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
            if (!cancelled) setContentPaneTheme(theme);
          }, 120);
        } catch {
          if (!cancelled) setContentPaneTheme(null);
        }
      })();
    });

    return () => {
      cancelled = true;
      cancelIdle?.();
      cancelTheme?.();
      for (const t of preloadTimers) window.clearTimeout(t);
    };
  }, [logoUrl, artForTheme, sheetOpen]);

  const stageStyle = useMemo(
    () => (contentPaneTheme ? (themeToStageCssVars(contentPaneTheme) as CSSProperties) : undefined),
    [contentPaneTheme]
  );

  if (!active || !nowPlaying || !sheetOpen) return null;

  const title = mediaDisplayTitle(nowPlaying);
  const sub = mediaDisplaySubtitle(nowPlaying);
  const artKey = mediaArtCacheKey(nowPlaying);
  const art = nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl);
  const details = nowPlayingDetailLines(nowPlaying, meta, title, sub, {
    albumTitle: castPlaylist?.albumTitle,
  });
  const app = formatAppLabel(nowPlaying.attributes?.app_name || nowPlaying.attributes?.source);
  const device = mediaDeviceLabel(nowPlaying);
  const artistLine = isMusic ? nowPlayingMiniSub(nowPlaying, meta) : '';
  // Album lives in the queue chip when present — don't duplicate under the title.
  const secondaryLine = castPlaylist
    ? artistLine && artistLine !== details.headline
      ? artistLine
      : ''
    : details.episodeLine ||
      (artistLine && artistLine !== details.headline ? artistLine : '');

  const seekTo = (ratio: number) => {
    if (!caps.seek || duration <= 0) return;
    void call('media_seek', {
      seek_position: Math.max(0, Math.min(duration, ratio * duration)),
    });
  };

  const goFullscreen = () => {
    setSheetOpen(false);
    navigate(appPath('/now-playing'));
  };

  return createPortal(
    <>
      <button
        type="button"
        className="nav-scrim now-playing-sheet__scrim"
        aria-label="Dismiss now playing"
        onClick={() => setSheetOpen(false)}
      />
      <div
        className={`now-playing-sheet now-playing-sheet--enter${contentPaneTheme ? ' now-playing-sheet--themed' : ''}${
          castPlaylist ? ' now-playing-sheet--queued' : ''
        } ${nowPlayingArtFrameClass('now-playing-sheet', meta, { isMusic })}`}
        style={stageStyle}
        data-logo-theme={contentPaneTheme?.surface || undefined}
        role="dialog"
        aria-label="Now playing details"
      >
        <button
          type="button"
          className="now-playing-sheet__tab"
          aria-label="Minimize now playing"
          onClick={() => setSheetOpen(false)}
        >
          <MinimizeIcon />
        </button>
        <button
          type="button"
          className="now-playing-sheet__expand"
          aria-label="Open now playing"
          onClick={goFullscreen}
        >
          <MaximizeIcon />
        </button>
        <div className="now-playing-sheet__body">
          <NowPlayingArt
            mediaKey={artKey}
            src={art}
            className="now-playing-sheet__art"
            placeholderClassName="now-playing-sheet__art--ph"
            preset="sheetArt"
          />
          <div className="now-playing-sheet__main">
            <div className="muted now-playing-sheet__device">
              {device}
              {app ? ` · ${app}` : ''}
            </div>
            <NowPlayingTitle
              title={details.headline}
              meta={meta}
              as="strong"
              className="now-playing-sheet__title"
              preferText={isMusic}
            />
            {secondaryLine ? (
              <div className="muted now-playing-sheet__ep">{secondaryLine}</div>
            ) : null}
            {castPlaylist ? (
              <button
                type="button"
                className="now-playing-sheet__queue"
                onClick={goFullscreen}
              >
                <span className="now-playing-sheet__queue-label">
                  {castPlaylist.albumTitle?.trim() || 'Album'}
                </span>
                <span className="muted now-playing-sheet__queue-count">
                  {castPlaylist.index + 1}/{castPlaylist.trackCount}
                </span>
              </button>
            ) : null}
            {!isMusic ? (
              <NowPlayingAddToUpNext compact className="now-playing-sheet__add-upnext" />
            ) : null}
            <NowPlayingSeekBar
              position={position}
              duration={duration}
              seekable={caps.seek}
              playing={nowPlaying.state === 'playing'}
              onSeek={seekTo}
            />
            <div className="now-playing-sheet__actions">
              <NowPlayingTransport entity={nowPlaying} caps={caps} call={call} compact />
              <NowPlayingVolume entity={nowPlaying} caps={caps} call={call} />
            </div>
            {!isMusic ? (
              <NowPlayingSyncControls compact className="now-playing-sheet__sync" />
            ) : null}
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}
