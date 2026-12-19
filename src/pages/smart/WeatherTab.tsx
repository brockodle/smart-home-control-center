import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import Button from '../../components/Button';
import Loader from '../../components/Loader';
import WeatherLocationControl from '../../components/WeatherLocationControl';
import WeatherDayDrawer from '../../components/weather/WeatherDayDrawer';
import WeatherFxStage from '../../components/weather/WeatherFxStage';
import WeatherGlyph from '../../components/weather/WeatherGlyph';
import { api } from '../../lib/api';
import { formatWeatherSimLabel, useDevDebug } from '../../lib/devDebug';
import {
  afterPaintThenIdle,
  INTERACTION_MS,
  useInteractionPause,
  useMountAfterInteraction,
  usePageEnterGate,
} from '../../lib/interactionPriority';
import { dayTempThemeCssVars, dayTempThemeFromHiLo, resolveIsNight, resolveWeatherAtmosphere } from '../../lib/weatherAtmosphere';
import { KIOSK_MQ, MOBILE_MQ, useMediaQuery } from '../../lib/useMediaQuery';
import { useSelectionContentGate } from '../../lib/useSelectionContentGate';
import {
  reverseWeatherPlaceLabel,
  startWeatherLocationSession,
  useWeatherGeoStatus,
  useWeatherSessionLocation,
  weatherLocationQuery,
} from '../../lib/weatherLocation';

type WeatherCurrent = {
  temperature: number;
  apparentTemperature: number | null;
  humidity: number | null;
  windSpeed: number | null;
  unit: 'F' | 'C';
  condition: string;
  conditionCode: number;
  label: string;
  isDay?: boolean;
  sunrise?: string | null;
  sunset?: string | null;
};

type WeatherDaily = {
  date: string;
  tempMax: number;
  tempMin: number;
  precipProbability: number | null;
  precipSumIn?: number | null;
  windSpeedMax?: number | null;
  windDirDeg?: number | null;
  condition: string;
  conditionCode: number;
  skyCode?: number;
  precipKind?: 'drizzle' | 'rain' | 'snow' | 'storm' | null;
};

type WeatherHourly = {
  time: string;
  weatherCode: number;
  precipProbability: number | null;
  temperature: number | null;
  windSpeed: number | null;
};

type ForecastResponse = {
  available: boolean;
  location: { latitude: number; longitude: number; timezone?: string } | null;
  current: WeatherCurrent | null;
  daily: WeatherDaily[];
  hourly?: WeatherHourly[];
  fetchedAt?: string;
};

type WeatherTabProps = {
  onBack?: () => void;
};

function formatDayLabel(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  if (sameDay) return 'Today';
  return d.toLocaleDateString(undefined, { weekday: 'short' });
}

function formatUpdated(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function WeatherTab({ onBack }: WeatherTabProps) {
  const pageReady = usePageEnterGate();
  const debug = useDevDebug();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const isMobile = useMediaQuery(MOBILE_MQ) && !isKiosk;
  // Stall background polls/prefetch while weather FX owns the main thread.
  useInteractionPause(true);
  const sessionLoc = useWeatherSessionLocation();
  const geoStatus = useWeatherGeoStatus();
  const locating = geoStatus.phase === 'locating';
  const locKey = sessionLoc
    ? `${sessionLoc.source}:${sessionLoc.latitude.toFixed(3)},${sessionLoc.longitude.toFixed(3)}`
    : 'none';
  // Split location chrome (immediate) from forecast commit (after selection transition).
  const contentLocKey = useSelectionContentGate(locKey);
  const locationGating = locKey !== contentLocKey;
  const [loading, setLoading] = useState(true);
  const [locationLoading, setLocationLoading] = useState(false);
  const [error, setError] = useState('');
  const [forecast, setForecast] = useState<ForecastResponse | null>(null);
  const [placeLabel, setPlaceLabel] = useState('');
  const [fxReady, setFxReady] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');
  const contentDate = useSelectionContentGate(selectedDate);
  const dayDrawerOpen = Boolean(selectedDate);
  const dayPending = Boolean(selectedDate && selectedDate !== contentDate);
  const seenContentLocKey = useRef<string | null>(null);
  const fetchGen = useRef(0);

  useEffect(() => {
    startWeatherLocationSession();
  }, []);

  const refresh = useCallback(
    async (opts: { initial?: boolean; force?: boolean; silent?: boolean } = {}) => {
      const { initial = false, force = false, silent = false } = opts;
      const gen = ++fetchGen.current;
      const q = weatherLocationQuery(sessionLoc);
      if (!q) {
        // Keep last painted forecast while GPS runs or search is empty.
        setError('');
        if (initial) setLoading(false);
        if (!silent) setLocationLoading(false);
        return;
      }
      if (initial) setLoading(true);
      else if (!silent) setLocationLoading(true);
      try {
        const params = new URLSearchParams(q.startsWith('?') ? q.slice(1) : q);
        if (force) params.set('force', '1');
        const data = await api<ForecastResponse>(`/api/weather/forecast?${params.toString()}`);
        if (gen !== fetchGen.current) return;
        setForecast(data);
        setError('');
      } catch (err) {
        if (gen !== fetchGen.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (gen !== fetchGen.current) return;
        if (initial) setLoading(false);
        if (!silent) setLocationLoading(false);
      }
    },
    [sessionLoc]
  );

  useMountAfterInteraction(() => {
    seenContentLocKey.current = contentLocKey;
    void refresh({ initial: true });
  });

  // Location change: fetch as soon as gated content key moves — including while GPS is still refining.
  useEffect(() => {
    if (!pageReady) return;
    if (seenContentLocKey.current === null) return;
    if (seenContentLocKey.current === contentLocKey) return;
    seenContentLocKey.current = contentLocKey;
    setSelectedDate('');
    if (contentLocKey === 'none') return;
    void refresh({ force: true });
  }, [contentLocKey, pageReady, refresh]);

  // Flourish last: keep FX running under location overlays — no full re-paint.
  useEffect(() => {
    if (!pageReady || loading) {
      setFxReady(false);
      return;
    }
    if (locationGating || locationLoading || locating) return;
    return afterPaintThenIdle(() => setFxReady(true), INTERACTION_MS.mountIdle);
  }, [pageReady, loading, locationGating, locationLoading, locating, contentLocKey]);

  useEffect(() => {
    if (!pageReady || locationGating || locationLoading || locating) return;
    const id = setInterval(() => void refresh({ silent: true }), 15 * 60_000);
    return () => clearInterval(id);
  }, [pageReady, locationGating, locationLoading, locating, refresh]);

  useEffect(() => {
    if (locationGating || locationLoading || locating) return;
    let cancelled = false;
    const sessionLabel =
      sessionLoc?.label &&
      sessionLoc.label !== 'Current location' &&
      sessionLoc.label !== 'Custom location'
        ? sessionLoc.label
        : '';
    if (sessionLabel) {
      setPlaceLabel(sessionLabel);
      return;
    }
    const lat = sessionLoc?.latitude;
    const lon = sessionLoc?.longitude;
    if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      setPlaceLabel(sessionLoc?.label || '');
      return;
    }
    void reverseWeatherPlaceLabel(lat, lon).then((label) => {
      if (cancelled) return;
      setPlaceLabel(label || sessionLoc?.label || '');
    });
    return () => {
      cancelled = true;
    };
  }, [
    locationGating,
    locationLoading,
    locating,
    sessionLoc?.label,
    sessionLoc?.latitude,
    sessionLoc?.longitude,
  ]);

  const atmosphere = useMemo(() => {
    if (debug.weatherSim) {
      return resolveWeatherAtmosphere({
        temperature: debug.weatherSim.temperature,
        unit: debug.weatherSim.unit,
        conditionCode: debug.weatherSim.conditionCode,
        windSpeed: debug.weatherSim.windSpeed,
        humidity: debug.weatherSim.humidity,
        isNight: Boolean(debug.weatherSim.isNight),
      });
    }
    const current = forecast?.current;
    if (!current) return null;
    return resolveWeatherAtmosphere({
      temperature: current.temperature,
      unit: current.unit,
      conditionCode: current.conditionCode,
      windSpeed: current.windSpeed,
      humidity: current.humidity,
      isNight: resolveIsNight({
        sunrise: current.sunrise,
        sunset: current.sunset,
        isDay: current.isDay,
      }),
    });
  }, [forecast, debug.weatherSim]);

  const closeDayDrawer = useCallback(() => setSelectedDate(''), []);

  const selectedDay =
    forecast?.daily.find((d) => d.date === selectedDate) ??
    (contentDate ? forecast?.daily.find((d) => d.date === contentDate) : null) ??
    null;
  const openDay = forecast?.daily.find((d) => d.date === contentDate) ?? null;
  const openHours = useMemo(() => {
    if (!contentDate) return [];
    return (forecast?.hourly || []).filter((h) => h.time.startsWith(contentDate));
  }, [forecast?.hourly, contentDate]);

  const stageBusy =
    locationGating || locationLoading || (locating && !forecast?.available);
  const busyLabel = locating
    ? geoStatus.message || 'Getting location…'
    : 'Updating location…';

  const liveCurrent = forecast?.current ?? null;
  const current: WeatherCurrent | null = debug.weatherSim
    ? {
        temperature: debug.weatherSim.temperature,
        apparentTemperature: debug.weatherSim.temperature,
        humidity: debug.weatherSim.humidity,
        windSpeed: debug.weatherSim.windSpeed,
        unit: debug.weatherSim.unit,
        condition: debug.weatherSim.condition,
        conditionCode: debug.weatherSim.conditionCode,
        label: formatWeatherSimLabel(debug.weatherSim),
      }
    : liveCurrent;

  const hasForecast = Boolean(forecast?.available && current && atmosphere) || Boolean(debug.weatherSim);
  const failMsg =
    geoStatus.phase === 'failed' && geoStatus.message
      ? geoStatus.message
      : error || null;
  const initialLoading = loading && !debug.weatherSim && !forecast?.available;

  const daily = forecast?.daily || [];
  const updated = formatUpdated(forecast?.fetchedAt);
  const unit = current?.unit ?? 'F';

  // Single stable shell — never remount location chrome on locating/empty transitions
  // (remounts were dropping mid-flight geolocation UX and looked like "no lat/lon").
  return (
    <div
      className={[
        'weather-tab',
        'weather-tab--immersive',
        hasForecast && atmosphere ? `weather-tab--${atmosphere.primary}` : 'weather-tab--empty',
        dayDrawerOpen ? 'weather-tab--drawer-open' : '',
        stageBusy ? 'weather-tab--loc-busy' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={(atmosphere?.cssVars as CSSProperties) || undefined}
    >
      {hasForecast && atmosphere && fxReady ? (
        <WeatherFxStage
          atmosphere={atmosphere}
          mode="immersive"
          className="weather-tab__fx"
          deferMs={0}
        />
      ) : hasForecast && atmosphere ? (
        <div
          className="weather-tab__fx weather-fx weather-fx--pending weather-fx--immersive"
          style={atmosphere.cssVars as CSSProperties}
          aria-hidden
        />
      ) : null}

      <div className="weather-tab__chrome">
        <div className="weather-tab__exit">
          {onBack ? (
            <Button size="small" className="weather-tab__back" onClick={onBack}>
              Back
            </Button>
          ) : null}
          <WeatherLocationControl className="weather-tab__location" />
        </div>
      </div>

      {!hasForecast ? (
        <div className="weather-tab__status" role="status" aria-live="polite">
          {initialLoading || locating ? (
            <>
              <Loader label={locating ? busyLabel : 'Loading weather…'} />
              {locating ? (
                <p className="muted weather-tab__status-hint">
                  This can take a few seconds. You can also search a city, ZIP, or street address
                  above.
                </p>
              ) : null}
            </>
          ) : (
            <>
              {failMsg ? <p className="error weather-tab__status-msg">{failMsg}</p> : null}
              <p className="muted weather-tab__status-msg">
                {isKiosk
                  ? failMsg
                    ? 'Use the search field above to set a place — this display has no GPS.'
                    : 'Search a city, ZIP, or street address above to load weather for that place.'
                  : failMsg
                    ? 'Use the search field above, or tap the target icon to try GPS again.'
                    : 'Search a city, ZIP, or street address above — or tap the target icon for GPS.'}
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="weather-tab__content">
          {stageBusy ? <Loader overlay label={busyLabel} /> : null}
          {debug.weatherSim ? (
            <p className="weather-tab__sim-banner" role="status">
              Debug sim · {formatWeatherSimLabel(debug.weatherSim)}
            </p>
          ) : null}
          {error && !stageBusy ? <p className="error">{error}</p> : null}

          <div className="weather-tab__stage">
            <section className="weather-tab__hero">
              <WeatherGlyph
                code={current!.conditionCode}
                size={isKiosk ? 160 : 220}
                className="weather-tab__hero-icon"
              />
              <div className="weather-tab__hero-text">
                <p className="weather-tab__temp">
                  {current!.temperature}
                  <span className="weather-tab__unit">°{current!.unit}</span>
                </p>
                <p className="weather-tab__condition">{current!.condition}</p>
                {placeLabel ? <p className="weather-tab__place">{placeLabel}</p> : null}
              </div>
              <div className="weather-tab__chips">
                {current!.apparentTemperature != null ? (
                  <span className="weather-tab__chip">
                    Feels {Math.round(current!.apparentTemperature)}°
                  </span>
                ) : null}
                {current!.humidity != null ? (
                  <span className="weather-tab__chip">{Math.round(current!.humidity)}% humid</span>
                ) : null}
                {current!.windSpeed != null ? (
                  <span className="weather-tab__chip">{Math.round(current!.windSpeed)} mph</span>
                ) : null}
              </div>
            </section>

            <section className="weather-tab__forecast">
              <h3 className="weather-tab__section-title">7-day forecast</h3>
              <div className="weather-tab__grid">
                {daily.slice(0, 7).map((day) => {
                  const theme = dayTempThemeFromHiLo(day.tempMax, day.tempMin, unit);
                  const mixed = day.condition.includes('·');
                  const skyCode = day.skyCode ?? day.conditionCode;
                  const glyphCode = mixed ? skyCode : day.conditionCode;
                  const precipOverlay = mixed ? day.precipKind ?? null : null;
                  const clearish =
                    !precipOverlay &&
                    (glyphCode === 0 || glyphCode === 1 || glyphCode === 2);
                  const active = selectedDate === day.date;
                  return (
                    <div key={day.date} className="weather-tab__cell-wrap">
                      <button
                        type="button"
                        className={[
                          'weather-tab__cell',
                          clearish ? 'weather-tab__cell--clear' : '',
                          active ? 'weather-tab__cell--active' : '',
                          stageBusy ? 'weather-tab__cell--pending' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={dayTempThemeCssVars(theme) as CSSProperties}
                        onClick={() =>
                          setSelectedDate((prev) => (prev === day.date ? '' : day.date))
                        }
                        aria-pressed={active}
                        disabled={stageBusy}
                      >
                        <WeatherGlyph
                          code={glyphCode}
                          precip={precipOverlay}
                          size={isKiosk ? 40 : 96}
                          className="weather-tab__cell-icon"
                        />
                        <div className="weather-tab__cell-body">
                          <span className="weather-tab__day-name">{formatDayLabel(day.date)}</span>
                          <span className="weather-tab__day-condition" title={day.condition}>
                            {day.condition}
                          </span>
                          <span className="weather-tab__day-temps">
                            <span className="weather-tab__high">{day.tempMax}°</span>
                            <span className="weather-tab__low">{day.tempMin}°</span>
                            {day.precipProbability != null && day.precipProbability > 0 ? (
                              <span className="weather-tab__day-precip">
                                {day.precipProbability}%
                              </span>
                            ) : null}
                          </span>
                        </div>
                      </button>
                    </div>
                  );
                })}
                <div
                  className={[
                    'weather-tab__cell',
                    'weather-tab__cell--meta',
                    stageBusy ? 'weather-tab__cell--pending' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  style={dayTempThemeCssVars(dayTempThemeFromHiLo(60, 50, 'F')) as CSSProperties}
                >
                  <div className="weather-tab__cell-body weather-tab__cell-body--meta">
                    <span className="weather-tab__meta-label">Updated</span>
                    <span className="weather-tab__meta-value">{updated || '—'}</span>
                    <a
                      className="weather-tab__meta-link"
                      href="https://open-meteo.com/"
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open-Meteo
                    </a>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      )}

      {hasForecast ? (
        <WeatherDayDrawer
          open={dayDrawerOpen}
          mobile={isMobile}
          pending={dayPending}
          day={openDay ?? selectedDay}
          hours={openHours}
          unit={unit}
          onClose={closeDayDrawer}
        />
      ) : null}
    </div>
  );
}
