import { useEffect, useState } from 'react';

export type WeatherFxQuality = 'light' | 'full';

const STORAGE_KEY = 'weatherFxQuality';
const LISTENERS = new Set<(q: WeatherFxQuality) => void>();

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function readWeatherFxQuality(): WeatherFxQuality {
  if (typeof window === 'undefined') return 'light';
  if (prefersReducedMotion()) return 'light';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'full' || raw === 'light') return raw;
  } catch {
    /* ignore */
  }
  return 'full';
}

export function writeWeatherFxQuality(quality: WeatherFxQuality): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, quality);
  } catch {
    /* ignore */
  }
  for (const listener of LISTENERS) listener(quality);
}

export function subscribeWeatherFxQuality(listener: (q: WeatherFxQuality) => void): () => void {
  LISTENERS.add(listener);
  listener(readWeatherFxQuality());
  return () => {
    LISTENERS.delete(listener);
  };
}

export function useWeatherFxQuality(): {
  quality: WeatherFxQuality;
  setQuality: (q: WeatherFxQuality) => void;
  reducedMotion: boolean;
} {
  const [quality, setQualityState] = useState<WeatherFxQuality>(() => readWeatherFxQuality());
  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());

  useEffect(() => subscribeWeatherFxQuality(setQualityState), []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      setReducedMotion(mq.matches);
      if (mq.matches) setQualityState('light');
      else setQualityState(readWeatherFxQuality());
    };
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  return {
    quality: reducedMotion ? 'light' : quality,
    setQuality: (q) => {
      if (prefersReducedMotion()) return;
      writeWeatherFxQuality(q);
      setQualityState(q);
    },
    reducedMotion,
  };
}
