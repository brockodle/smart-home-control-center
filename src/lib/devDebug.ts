import { useEffect, useState } from 'react';
import type { WeatherLocationMode } from './weatherNetworkPolicy';

/** Client-only debug overrides for kiosk / LAN testing (no server). */

export type { WeatherLocationMode };

export type WeatherSimPresetId =
  | 'clear'
  | 'partly'
  | 'cloudy'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'tropicalRain'
  | 'snow'
  | 'storm'
  | 'hot'
  | 'cold';

export type WeatherSimOverride = {
  presetId: WeatherSimPresetId;
  temperature: number;
  unit: 'F' | 'C';
  conditionCode: number;
  condition: string;
  windSpeed: number;
  humidity: number;
  /** Force night celestial body / palette in weather FX. */
  isNight?: boolean;
};

export type WeatherSimPreset = {
  id: WeatherSimPresetId;
  label: string;
  temperature: number;
  unit: 'F' | 'C';
  conditionCode: number;
  condition: string;
  windSpeed: number;
  humidity: number;
};

export const WEATHER_SIM_PRESETS: WeatherSimPreset[] = [
  {
    id: 'clear',
    label: 'Clear · mild',
    temperature: 68,
    unit: 'F',
    conditionCode: 0,
    condition: 'Clear',
    windSpeed: 4,
    humidity: 45,
  },
  {
    id: 'partly',
    label: 'Partly cloudy',
    temperature: 64,
    unit: 'F',
    conditionCode: 2,
    condition: 'Partly cloudy',
    windSpeed: 6,
    humidity: 50,
  },
  {
    id: 'cloudy',
    label: 'Overcast',
    temperature: 58,
    unit: 'F',
    conditionCode: 3,
    condition: 'Overcast',
    windSpeed: 8,
    humidity: 62,
  },
  {
    id: 'fog',
    label: 'Fog',
    temperature: 52,
    unit: 'F',
    conditionCode: 45,
    condition: 'Foggy',
    windSpeed: 2,
    humidity: 92,
  },
  {
    id: 'drizzle',
    label: 'Drizzle',
    temperature: 55,
    unit: 'F',
    conditionCode: 51,
    condition: 'Drizzle',
    windSpeed: 5,
    humidity: 80,
  },
  {
    id: 'rain',
    label: 'Rain',
    temperature: 54,
    unit: 'F',
    conditionCode: 63,
    condition: 'Rain',
    windSpeed: 12,
    humidity: 88,
  },
  {
    id: 'tropicalRain',
    label: 'Warm rain',
    temperature: 82,
    unit: 'F',
    conditionCode: 65,
    condition: 'Heavy rain',
    windSpeed: 10,
    humidity: 90,
  },
  {
    id: 'snow',
    label: 'Snow',
    temperature: 28,
    unit: 'F',
    conditionCode: 73,
    condition: 'Snow',
    windSpeed: 9,
    humidity: 70,
  },
  {
    id: 'storm',
    label: 'Thunderstorm',
    temperature: 66,
    unit: 'F',
    conditionCode: 95,
    condition: 'Thunderstorm',
    windSpeed: 22,
    humidity: 85,
  },
  {
    id: 'hot',
    label: 'Hot clear',
    temperature: 96,
    unit: 'F',
    conditionCode: 0,
    condition: 'Clear',
    windSpeed: 3,
    humidity: 25,
  },
  {
    id: 'cold',
    label: 'Cold clear',
    temperature: 18,
    unit: 'F',
    conditionCode: 0,
    condition: 'Clear',
    windSpeed: 14,
    humidity: 40,
  },
];

type DevDebugState = {
  panelOpen: boolean;
  weatherSim: WeatherSimOverride | null;
  ambientForced: boolean;
  fxPaused: boolean;
  /** Auto uses connection.type / private-LAN hint; roaming|stationary force SoT. */
  weatherLocationMode: WeatherLocationMode;
};

const MODE_STORAGE_KEY = 'devDebugWeatherLocationMode';
const LISTENERS = new Set<(s: DevDebugState) => void>();

function readStoredMode(): WeatherLocationMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.sessionStorage.getItem(MODE_STORAGE_KEY);
    if (raw === 'roaming' || raw === 'stationary' || raw === 'auto') return raw;
  } catch {
    /* ignore */
  }
  return 'auto';
}

let state: DevDebugState = {
  panelOpen: false,
  weatherSim: null,
  ambientForced: false,
  fxPaused: false,
  weatherLocationMode: readStoredMode(),
};

function emit() {
  const snap = { ...state };
  for (const l of LISTENERS) l(snap);
}

export function getDevDebugState(): DevDebugState {
  return state;
}

export function subscribeDevDebug(listener: (s: DevDebugState) => void): () => void {
  LISTENERS.add(listener);
  listener(state);
  return () => {
    LISTENERS.delete(listener);
  };
}

export function useDevDebug(): DevDebugState {
  const [s, setS] = useState(state);
  useEffect(() => subscribeDevDebug(setS), []);
  return s;
}

export function toggleDevDebugPanel(open?: boolean): void {
  state = {
    ...state,
    panelOpen: typeof open === 'boolean' ? open : !state.panelOpen,
  };
  emit();
}

export function setWeatherSimFromPreset(id: WeatherSimPresetId | null): void {
  if (!id) {
    state = { ...state, weatherSim: null };
    emit();
    return;
  }
  const preset = WEATHER_SIM_PRESETS.find((p) => p.id === id);
  if (!preset) return;
  state = {
    ...state,
    weatherSim: {
      presetId: preset.id,
      temperature: preset.temperature,
      unit: preset.unit,
      conditionCode: preset.conditionCode,
      condition: preset.condition,
      windSpeed: preset.windSpeed,
      humidity: preset.humidity,
    },
  };
  emit();
}

export function patchWeatherSim(patch: Partial<Omit<WeatherSimOverride, 'presetId'>>): void {
  if (!state.weatherSim) return;
  state = {
    ...state,
    weatherSim: { ...state.weatherSim, ...patch },
  };
  emit();
}

export function setAmbientForced(forced: boolean): void {
  state = { ...state, ambientForced: forced };
  emit();
}

export function setFxPaused(paused: boolean): void {
  state = { ...state, fxPaused: paused };
  emit();
}

export function setWeatherLocationMode(mode: WeatherLocationMode): void {
  state = { ...state, weatherLocationMode: mode };
  try {
    window.sessionStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
  emit();
}

export function clearDevDebugOverrides(): void {
  state = {
    ...state,
    weatherSim: null,
    ambientForced: false,
    fxPaused: false,
    weatherLocationMode: 'auto',
  };
  try {
    window.sessionStorage.removeItem(MODE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  emit();
}

export function formatWeatherSimLabel(sim: WeatherSimOverride): string {
  const night = sim.isNight ? ' · night' : '';
  return `${Math.round(sim.temperature)}°${sim.unit} · ${sim.condition}${night}`;
}
