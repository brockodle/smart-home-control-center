import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import {
  afterPaintThenIdle,
  INTERACTION_MS,
  usePageEnterGate,
} from '../lib/interactionPriority';
import { useHeaderWeather, type HeaderWeather } from '../lib/headerWeather';
import { msUntilNextPacificMidnight } from '../lib/pacificDate';
import { themeFromPoster, themeToStageCssVars, type PosterTheme } from '../lib/posterTheme';
import { appPath } from '../lib/trailingSlash';
import { KIOSK_MQ, useMediaQuery } from '../lib/useMediaQuery';
import { useWeatherSessionLocation } from '../lib/weatherLocation';
import { weatherCodeLabel } from '../lib/weatherLabels';
import Button from './Button';
import Loader from './Loader';
import ResponsiveImg from './ResponsiveImg';
import Reveal from './Reveal';
import WeatherGlyph from './weather/WeatherGlyph';

export type HomeTodayItem = {
  id: string;
  source: 'upnext' | 'jellyfin' | 'audiobookshelf';
  title: string;
  subtitle?: string | null;
  posterUrl?: string | null;
  href: string;
};

type HomeTodayPayload = {
  today: HomeTodayItem[];
  continue: HomeTodayItem[];
};

/** Kiosk: one 2-col row per segment. Phone/desktop: up to two rows of Continue. */
function capsForShell(isKiosk: boolean): { today: number; continue: number } {
  if (isKiosk) return { today: 2, continue: 2 };
  return { today: 2, continue: 4 };
}

function actionLabel(kind: 'today' | 'continue'): string {
  return kind === 'continue' ? 'Continue' : 'Open';
}

function Row({
  item,
  kind,
  theme,
  onOpen,
}: {
  item: HomeTodayItem;
  kind: 'today' | 'continue';
  theme: PosterTheme | null | undefined;
  onOpen: (href: string) => void;
}) {
  const go = () => onOpen(item.href);
  const themed = Boolean(theme);
  const style = theme ? (themeToStageCssVars(theme) as CSSProperties) : undefined;
  return (
    <div
      className={`hub-today__item${themed ? ' hub-today__item--themed' : ''}`}
      style={style}
    >
      <button type="button" className="hub-today__hit" onClick={go}>
        <span className="hub-today__poster">
          {item.posterUrl ? (
            <ResponsiveImg
              src={item.posterUrl}
              alt=""
              className="hub-today__poster-img"
              preset="searchPoster"
            />
          ) : (
            <span className="hub-today__poster-ph" aria-hidden />
          )}
        </span>
        <span className="hub-today__body">
          <span className="hub-today__row-title">{item.title}</span>
          {item.subtitle ? <span className="hub-today__row-sub">{item.subtitle}</span> : null}
        </span>
      </button>
      <div className="hub-today__actions">
        <Button
          size="small"
          variant="gold"
          className="hub-today__action"
          onClick={(e) => {
            e.stopPropagation();
            go();
          }}
        >
          {actionLabel(kind)}
        </Button>
      </div>
    </div>
  );
}

function shortPlace(label: string | null | undefined): string {
  const raw = (label || '').trim();
  if (!raw) return '';
  const first = raw.split(',')[0]?.trim() || raw;
  return first.length > 28 ? `${first.slice(0, 27)}…` : first;
}

function WeatherPip({
  weather,
  placeLabel,
  visible,
  onOpen,
}: {
  weather: HeaderWeather | null;
  placeLabel?: string | null;
  visible: boolean;
  onOpen: () => void;
}) {
  const temp =
    weather && Number.isFinite(weather.temperature)
      ? `${Math.round(weather.temperature)}°${weather.unit}`
      : null;
  const condition =
    (weather?.condition || '').trim() ||
    (weather && weather.conditionCode >= 0 ? weatherCodeLabel(weather.conditionCode) : '');
  const place = shortPlace(placeLabel);
  const ready = Boolean(temp);

  return (
    <div
      className={`hub-today__weather${visible ? ' hub-today__weather--in' : ' hub-today__weather--out'}`}
      aria-hidden={!visible}
    >
      {ready ? (
        <button type="button" className="hub-today__weather-hit" onClick={onOpen}>
          <WeatherGlyph
            code={weather?.conditionCode ?? -1}
            size={28}
            className="hub-today__weather-glyph"
          />
          <span className="hub-today__weather-body">
            <span className="hub-today__weather-temp">{temp}</span>
            {condition ? <span className="hub-today__weather-cond">{condition}</span> : null}
            {place ? <span className="hub-today__weather-place">{place}</span> : null}
          </span>
        </button>
      ) : (
        <div className="hub-today__weather-hit hub-today__weather-hit--empty">
          <span className="hub-today__weather-cond">Weather unavailable</span>
        </div>
      )}
    </div>
  );
}

function Band({
  kind,
  title,
  revealI,
  loading,
  items,
  themesById,
  onOpen,
  weather,
  placeLabel,
  onOpenWeather,
}: {
  kind: 'today' | 'continue';
  title: string;
  revealI: number;
  loading: boolean;
  items: HomeTodayItem[];
  themesById: Record<string, PosterTheme | null>;
  onOpen: (href: string) => void;
  weather?: HeaderWeather | null;
  placeLabel?: string | null;
  onOpenWeather?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const panelId = `hub-today-panel-${kind}`;
  const hasItems = items.length > 0;
  const showWeather = kind === 'today' && !loading && !hasItems;

  return (
    <div
      className={`hub-today__band hub-today__band--${kind}${open ? ' hub-today__band--open' : ' hub-today__band--closed'}`}
      style={{ '--reveal-i': revealI } as CSSProperties}
    >
      <button
        type="button"
        className="hub-today__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="hub-today__title">{title}</span>
        <span className="hub-today__chevron" aria-hidden />
      </button>

      <div
        id={panelId}
        className="hub-today__collapse"
        role="region"
        aria-label={title}
        {...(!open ? { inert: '' } : {})}
      >
        <div className="hub-today__collapse-inner">
          <div className={`hub-today__stage${kind === 'today' ? ' hub-today__stage--swap' : ''}`}>
            {loading ? (
              <Loader label={kind === 'today' ? 'Loading today…' : 'Loading continue…'} />
            ) : (
              <>
                {kind === 'today' ? (
                  <WeatherPip
                    weather={weather ?? null}
                    placeLabel={placeLabel}
                    visible={showWeather}
                    onOpen={() => onOpenWeather?.()}
                  />
                ) : null}
                {hasItems ? (
                  <Reveal
                    className={`hub-today__content${hasItems ? ' hub-today__content--in' : ''}`}
                    when={hasItems}
                  >
                    <ul className="hub-today__grid">
                      {items.map((item) => (
                        <li key={item.id}>
                          <Row
                            item={item}
                            kind={kind}
                            theme={themesById[item.id]}
                            onOpen={onOpen}
                          />
                        </li>
                      ))}
                    </ul>
                  </Reveal>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function HomeTodayModule() {
  const navigate = useNavigate();
  const pageReady = usePageEnterGate();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const caps = capsForShell(isKiosk);
  const weather = useHeaderWeather();
  const sessionLoc = useWeatherSessionLocation();
  const [chromeReady, setChromeReady] = useState(false);
  const [payload, setPayload] = useState<HomeTodayPayload | null>(null);
  const [fetched, setFetched] = useState(false);
  const [themesById, setThemesById] = useState<Record<string, PosterTheme | null>>({});
  const genRef = useRef(0);
  const themeGenRef = useRef(0);

  const load = useCallback((opts?: { silent?: boolean }) => {
    const gen = ++genRef.current;
    void api<HomeTodayPayload>('/api/home/today')
      .then((data) => {
        if (gen !== genRef.current) return;
        setPayload({
          today: Array.isArray(data.today) ? data.today : [],
          continue: Array.isArray(data.continue) ? data.continue : [],
        });
        setFetched(true);
      })
      .catch(() => {
        if (gen !== genRef.current) return;
        if (opts?.silent) return;
        setPayload((prev) => prev ?? { today: [], continue: [] });
        setFetched(true);
      });
  }, []);

  /* Shell after hub tiles get a frame — then fetch on idle. */
  useEffect(() => {
    if (!pageReady) {
      setChromeReady(false);
      return;
    }
    let cancelled = false;
    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    let idleCancel: (() => void) | null = null;

    idleCancel = afterPaintThenIdle(() => {
      if (cancelled) return;
      setChromeReady(true);
      load();
      const scheduleMidnight = () => {
        midnightTimer = setTimeout(() => {
          if (cancelled) return;
          load({ silent: true });
          scheduleMidnight();
        }, msUntilNextPacificMidnight());
      };
      scheduleMidnight();
    }, INTERACTION_MS.mountIdle);

    const onVis = () => {
      if (document.visibilityState === 'visible') load({ silent: true });
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      idleCancel?.();
      if (midnightTimer) clearTimeout(midnightTimer);
      document.removeEventListener('visibilitychange', onVis);
      genRef.current += 1;
    };
  }, [pageReady, load]);

  const todayItems = useMemo(
    () => (payload?.today || []).slice(0, caps.today),
    [payload, caps.today]
  );
  const continueItems = useMemo(
    () => (payload?.continue || []).slice(0, caps.continue),
    [payload, caps.continue]
  );

  const visibleItems = useMemo(
    () => [...todayItems, ...continueItems],
    [todayItems, continueItems]
  );

  const loading = chromeReady && !fetched;

  /* Poster themes after content paint — never block chrome / first paint. */
  useEffect(() => {
    if (!pageReady || !fetched || !visibleItems.length) return;
    const gen = ++themeGenRef.current;
    let cancelled = false;
    const idleCancel = afterPaintThenIdle(() => {
      if (cancelled || gen !== themeGenRef.current) return;
      void (async () => {
        for (const item of visibleItems) {
          if (cancelled || gen !== themeGenRef.current) return;
          const url = (item.posterUrl || '').trim();
          if (!url) {
            setThemesById((prev) => (prev[item.id] === null ? prev : { ...prev, [item.id]: null }));
            continue;
          }
          const theme = await themeFromPoster(url).catch(() => null);
          if (cancelled || gen !== themeGenRef.current) return;
          setThemesById((prev) => (prev[item.id] === theme ? prev : { ...prev, [item.id]: theme }));
        }
      })();
    });
    return () => {
      cancelled = true;
      idleCancel?.();
      themeGenRef.current += 1;
    };
  }, [pageReady, fetched, visibleItems]);

  if (!chromeReady) return null;

  const open = (href: string) => navigate(appPath(href));
  const openWeather = () => navigate(appPath('/smart/weather'));
  /* Today always stays; Continue only when loading or it has rows. */
  const showContinue = loading || continueItems.length > 0;
  let revealI = 0;

  return (
    <Reveal className="hub-today" cascade when={chromeReady}>
      <Band
        kind="today"
        title="Today"
        revealI={revealI++}
        loading={loading}
        items={todayItems}
        themesById={themesById}
        onOpen={open}
        weather={weather}
        placeLabel={sessionLoc?.label}
        onOpenWeather={openWeather}
      />
      {showContinue ? (
        <Band
          kind="continue"
          title="Continue"
          revealI={revealI++}
          loading={loading}
          items={continueItems}
          themesById={themesById}
          onOpen={open}
        />
      ) : null}
    </Reveal>
  );
}
