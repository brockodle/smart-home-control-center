import { useEffect, useState } from 'react';
import { api } from './api';
import { afterPaintThenIdle } from './scheduleUi';
import {
  startWeatherLocationSession,
  subscribeWeatherSessionLocation,
  weatherLocationQuery,
  type WeatherSessionLocation,
} from './weatherLocation';

export type HeaderWeather = {
  label: string;
  temperature: number;
  unit: 'F' | 'C';
  condition: string;
  conditionCode: number;
  isDay?: boolean;
  sunrise?: string | null;
  sunset?: string | null;
};

const LISTENERS = new Set<(weather: HeaderWeather | null) => void>();
let current: HeaderWeather | null = null;
let started = false;
let sessionLoc: WeatherSessionLocation | null = null;

function emit(weather: HeaderWeather | null) {
  current = weather;
  for (const listener of LISTENERS) listener(weather);
}

async function refresh() {
  const q = weatherLocationQuery(sessionLoc);
  if (!q) {
    emit(null);
    return;
  }
  try {
    const data = await api<{
      label?: string | null;
      temperature?: number | null;
      unit?: 'F' | 'C' | null;
      condition?: string | null;
      conditionCode?: number | null;
      isDay?: boolean | null;
      sunrise?: string | null;
      sunset?: string | null;
    }>(`/api/weather${q}`);
    const label = typeof data.label === 'string' && data.label.trim() ? data.label.trim() : '';
    const temperature = Number(data.temperature);
    const unit = data.unit === 'C' || data.unit === 'F' ? data.unit : 'F';
    const conditionCode = Number(data.conditionCode);
    if (!label || !Number.isFinite(temperature)) {
      emit(null);
      return;
    }
    emit({
      label,
      temperature,
      unit,
      condition: typeof data.condition === 'string' ? data.condition : '',
      conditionCode: Number.isFinite(conditionCode) ? conditionCode : -1,
      isDay: typeof data.isDay === 'boolean' ? data.isDay : undefined,
      sunrise: typeof data.sunrise === 'string' ? data.sunrise : null,
      sunset: typeof data.sunset === 'string' ? data.sunset : null,
    });
  } catch {
    /* keep last successful reading */
  }
}

export function getHeaderWeatherSnapshot(): HeaderWeather | null {
  return current;
}

export function subscribeHeaderWeather(listener: (weather: HeaderWeather | null) => void): () => void {
  LISTENERS.add(listener);
  listener(current);
  if (!started && typeof window !== 'undefined') {
    started = true;
    startWeatherLocationSession();
    subscribeWeatherSessionLocation((loc) => {
      const prev = sessionLoc;
      sessionLoc = loc;
      const changed =
        prev?.latitude !== loc?.latitude ||
        prev?.longitude !== loc?.longitude ||
        prev?.source !== loc?.source;
      if (changed) void refresh();
    });
    afterPaintThenIdle(() => {
      void refresh();
      window.setInterval(() => void refresh(), 15 * 60_000);
    });
  }
  return () => {
    LISTENERS.delete(listener);
  };
}

export function useHeaderWeather(): HeaderWeather | null {
  const [weather, setWeather] = useState<HeaderWeather | null>(current);
  useEffect(() => subscribeHeaderWeather(setWeather), []);
  return weather;
}
