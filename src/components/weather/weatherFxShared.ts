import type { WeatherAtmosphere, WeatherPrimary } from '../../lib/weatherAtmosphere';

export type WeatherFxMode = 'immersive' | 'ambient' | 'hub';

export type WeatherFxProps = {
  atmosphere: WeatherAtmosphere;
  mode: WeatherFxMode;
  /** Pause animation loops. */
  paused?: boolean;
  className?: string;
};

export function particleBudget(
  mode: WeatherFxMode,
  intensity: number,
  primary: WeatherPrimary,
  quality: 'light' | 'full' = 'light',
  precip = 0
): number {
  const base =
    mode === 'ambient' ? 48 : mode === 'hub' ? (quality === 'full' ? 110 : 88) : quality === 'full' ? 96 : 55;
  let n = base * (0.55 + intensity * 0.75);
  if (primary === 'storm') {
    n *= quality === 'full' ? 2.0 : 1.6;
  } else if (primary === 'rain') {
    // Drizzle (low precip) stays sparse; heavy rain densifies.
    // Hub keeps a higher floor so the full pane (incl. left column) stays populated.
    const rainScale =
      mode === 'hub'
        ? 0.55 + Math.min(1, Math.max(0, precip)) * (quality === 'full' ? 1.35 : 1.05)
        : 0.22 + Math.min(1, Math.max(0, precip)) * (quality === 'full' ? 1.55 : 1.15);
    n *= rainScale;
  } else if (primary === 'snow') {
    n *= quality === 'full' ? 1.7 : 1.35;
  }
  return Math.max(8, Math.round(n));
}

export function maxDpr(mode: WeatherFxMode, quality: 'light' | 'full'): number {
  if (mode === 'ambient') return 1.25;
  if (mode === 'hub') return 1.35;
  if (quality === 'full') return 1.5;
  return 1.35;
}

/** Ambient = edge-only; hub/immersive = full pane. */
export function isEdgeOnlyFxMode(mode: WeatherFxMode): boolean {
  return mode === 'ambient';
}
