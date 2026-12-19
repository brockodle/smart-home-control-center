import { useEffect, useState } from 'react';
import { useDevDebug } from '../../lib/devDebug';
import { useWeatherFxQuality } from '../../lib/weatherFxPrefs';
import type { WeatherAtmosphere } from '../../lib/weatherAtmosphere';
import type { WeatherFxMode } from './weatherFxShared';
import WeatherFxLight from './WeatherFxLight';
import WeatherFxFull, { WEATHER_FX_GL_REV } from './WeatherFxFull';

type Props = {
  atmosphere: WeatherAtmosphere;
  mode: WeatherFxMode;
  className?: string;
  /** Delay starting heavy FX until after interaction chrome. */
  deferMs?: number;
};

export default function WeatherFxStage({
  atmosphere,
  mode,
  className = '',
  deferMs = 0,
}: Props) {
  const { quality, reducedMotion } = useWeatherFxQuality();
  const debug = useDevDebug();
  const [ready, setReady] = useState(deferMs <= 0);
  const [docHidden, setDocHidden] = useState(false);

  useEffect(() => {
    if (deferMs <= 0) {
      setReady(true);
      return;
    }
    const id = window.setTimeout(() => setReady(true), deferMs);
    return () => window.clearTimeout(id);
  }, [deferMs]);

  useEffect(() => {
    const onVis = () => setDocHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  const paused = docHidden || debug.fxPaused;

  if (!ready) {
    return null;
  }

  const useFull = quality === 'full' && !reducedMotion;
  const armedClass = 'weather-fx--armed';
  const sharedClass = `${armedClass}${className ? ` ${className}` : ''}`;

  if (useFull) {
    // Full = denser Canvas2D (WebGL path retired: diagonal void + invisible rain on GLES).
    return (
      <WeatherFxFull
        key={`wx-full-${WEATHER_FX_GL_REV}-${mode}-${atmosphere.primary}-${atmosphere.isNight ? 'n' : 'd'}`}
        atmosphere={atmosphere}
        mode={mode}
        paused={paused}
        className={sharedClass}
      />
    );
  }

  return (
    <WeatherFxLight
      key={`wx-light-${mode}-${atmosphere.primary}-${atmosphere.isNight ? 'n' : 'd'}`}
      atmosphere={atmosphere}
      mode={mode}
      paused={paused}
      className={sharedClass}
    />
  );
}
