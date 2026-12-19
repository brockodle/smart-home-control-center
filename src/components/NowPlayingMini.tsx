import { useEffect, useState, type CSSProperties } from 'react';
import NowPlayingTitle from './NowPlayingTitle';
import { PlayPauseIcon } from './MediaIcons';
import {
  nowPlayingArtFrameClass,
  nowPlayingArtUrl,
  nowPlayingHeadline,
  nowPlayingMiniSub,
  looksLikeMusicCast,
} from './NowPlayingControls';
import {
  entityPictureUrl,
  isMediaPlayingUi,
  mediaArtCacheKey,
  trustedMeta,
  useNowPlayingShell,
} from '../lib/nowPlaying';
import { proxyMediaUrl } from '../lib/mediaUrl';
import { afterPaintThenIdle, yieldToMain } from '../lib/interactionPriority';
import { themeFromNowPlayingVisuals, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import ResponsiveImg from './ResponsiveImg';

type Props = {
  variant: 'peek' | 'drawer';
  onExpand?: () => void;
};

export default function NowPlayingMini({ variant, onExpand }: Props) {
  const { active, nowPlaying, caps, call, setSheetOpen, meta, castPlaylist } = useNowPlayingShell();
  const [paneTheme, setPaneTheme] = useState<PosterTheme | null>(null);

  const isMusic =
    Boolean(castPlaylist) || looksLikeMusicCast(nowPlaying, meta);
  const enrich = trustedMeta(meta);
  const logoUrl =
    isMusic || enrich?.type === 'audiobook' ? null : enrich?.logoUrl || null;
  const artForTheme =
    active && nowPlaying ? nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl) : null;

  useEffect(() => {
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    let cancelTheme: (() => void) | null = null;
    const preloadTimers: number[] = [];
    if (!active || !nowPlaying) {
      setPaneTheme(null);
      return;
    }
    // Peek is text-only chrome — skip canvas palette (major TBT on hub).
    if (variant === 'peek') {
      setPaneTheme(null);
      return;
    }
    const logoSrc = logoUrl ? proxyMediaUrl(logoUrl) || logoUrl : null;
    const artSrc = artForTheme ? proxyMediaUrl(artForTheme) || artForTheme : null;
    const themeLogo = logoSrc;
    if (!themeLogo && !artSrc) {
      setPaneTheme(null);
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
          await Promise.all([preload(themeLogo), preload(artSrc)]);
          if (cancelled) return;
          await yieldToMain();
          if (cancelled) return;
          const theme = await themeFromNowPlayingVisuals({
            logoUrl: themeLogo,
            artUrl: artSrc,
          });
          if (cancelled) return;
          // Step 5 — never on the same frames as peek/drawer chrome.
          cancelTheme = afterPaintThenIdle(() => {
            if (!cancelled) setPaneTheme(theme);
          }, 120);
        } catch {
          if (!cancelled) setPaneTheme(null);
        }
      })();
    });

    return () => {
      cancelled = true;
      cancelIdle?.();
      cancelTheme?.();
      for (const t of preloadTimers) window.clearTimeout(t);
    };
  }, [active, nowPlaying?.entity_id, logoUrl, artForTheme, variant]);

  if (!active || !nowPlaying) return null;

  const title = nowPlayingHeadline(nowPlaying, meta, { preferCastTitle: isMusic });
  const sub = nowPlayingMiniSub(nowPlaying, meta);
  const artKey = mediaArtCacheKey(nowPlaying);
  const art = nowPlayingArtUrl(nowPlaying, meta, entityPictureUrl);
  const playing = isMediaPlayingUi(nowPlaying.state);
  const isPeek = variant === 'peek';
  const stageStyle = paneTheme ? (themeToStageCssVars(paneTheme) as CSSProperties) : undefined;

  const expand = () => {
    onExpand?.();
    setSheetOpen(true);
  };

  return (
    <div
      className={`now-playing-mini now-playing-mini--${variant}${paneTheme ? ' now-playing-mini--themed' : ''} ${nowPlayingArtFrameClass(
        'now-playing-mini',
        meta,
        { isMusic }
      )}`}
      style={stageStyle}
      data-logo-theme={paneTheme?.surface || undefined}
      role="group"
      aria-label="Now playing"
    >
      <button
        type="button"
        className="now-playing-mini__hit"
        onClick={expand}
        aria-label={`Open now playing: ${title}`}
      >
        {art ? (
          <ResponsiveImg
            key={artKey}
            className="now-playing-mini__art"
            src={art}
            preset="miniArt"
            alt=""
            loading="eager"
          />
        ) : (
          <div key={artKey} className="now-playing-mini__art now-playing-mini__art--ph" />
        )}
        <div className="now-playing-mini__text">
          {isPeek || isMusic ? (
            <strong className="now-playing-mini__title now-playing-title now-playing-title--text">
              {title}
            </strong>
          ) : (
            <NowPlayingTitle
              title={title}
              meta={meta}
              as="strong"
              className="now-playing-mini__title"
              preferText={isMusic}
            />
          )}
          {sub ? <span className="now-playing-mini__sub muted">{sub}</span> : null}
        </div>
      </button>
      {!isPeek && caps.playPause ? (
        <button
          type="button"
          className="now-playing-mini__ctrl"
          aria-label={playing ? 'Pause' : 'Play'}
          onClick={(e) => {
            e.stopPropagation();
            void call('media_play_pause');
          }}
        >
          <PlayPauseIcon playing={playing} />
        </button>
      ) : null}
      <button
        type="button"
        className="now-playing-mini__expand"
        aria-label="Expand now playing"
        onClick={expand}
      >
        <span
          className={
            isPeek ? 'nav-fab__chevron' : 'now-playing-mini__icon now-playing-mini__icon--up'
          }
          aria-hidden
        />
      </button>
    </div>
  );
}
