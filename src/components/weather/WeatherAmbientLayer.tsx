import { useEffect, useMemo, useState, memo } from 'react';
import { useLocation } from 'react-router-dom';
import { formatWeatherSimLabel, useDevDebug } from '../../lib/devDebug';
import { useHeaderWeather } from '../../lib/headerWeather';
import {
  afterPaintThenIdle,
  INTERACTION_MS,
  pageEnterKeyFromPath,
  usePageEnterGate,
} from '../../lib/interactionPriority';
import { sectionFromPath } from '../../lib/shellTheme';
import { resolveIsNight, resolveWeatherAtmosphere } from '../../lib/weatherAtmosphere';
import WeatherFxStage from './WeatherFxStage';

/** Ambient edge FX app-wide; on hub, full-pane glass weather over the window scene. */
function WeatherAmbientLayer() {
  const weather = useHeaderWeather();
  const debug = useDevDebug();
  const location = useLocation();
  const pageReady = usePageEnterGate();
  const pageKey = pageEnterKeyFromPath(location.pathname);
  const [flourishReady, setFlourishReady] = useState(false);
  const section = sectionFromPath(location.pathname);
  const onHub = section === 'hub';

  // Flourish last: hide on every section navigate, then arm after page-enter + idle.
  useEffect(() => {
    setFlourishReady(false);
    if (!pageReady) return;
    return afterPaintThenIdle(() => setFlourishReady(true), INTERACTION_MS.mountIdle);
  }, [pageKey, pageReady]);

  const onWeather = location.pathname.includes('/smart/weather');
  const onNowPlaying = location.pathname.includes('/now-playing');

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
    if (!weather) return null;
    return resolveWeatherAtmosphere({
      temperature: weather.temperature,
      unit: weather.unit,
      conditionCode: weather.conditionCode,
      isNight: resolveIsNight({
        sunrise: weather.sunrise,
        sunset: weather.sunset,
        isDay: weather.isDay,
      }),
    });
  }, [weather, debug.weatherSim]);

  const hideForRoute = (onWeather || onNowPlaying) && !debug.ambientForced;
  if (!flourishReady || !atmosphere || hideForRoute) return null;

  return (
    <div
      className={[
        'weather-ambient',
        'weather-ambient--armed',
        onHub ? 'weather-ambient--hub' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-hidden
      data-sim={debug.weatherSim ? formatWeatherSimLabel(debug.weatherSim) : undefined}
    >
      <WeatherFxStage atmosphere={atmosphere} mode={onHub ? 'hub' : 'ambient'} deferMs={0} />
    </div>
  );
}

/** Memo: AppShell NP poll re-renders must not tear down / re-commit rain Canvas. */
export default memo(WeatherAmbientLayer);
