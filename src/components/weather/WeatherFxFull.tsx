import WeatherFxLight from './WeatherFxLight';
import type { WeatherFxProps } from './weatherFxShared';

/**
 * "Full" quality used to be a WebGL2 fullscreen shader. On ANGLE/GLES (and some
 * desktop GL stacks) an oversized coverage triangle — and even remounted quads via
 * HMR — left a hard diagonal void, and rain streaks were often invisible.
 *
 * Full now means denser Canvas2D atmosphere (same painter as Light, higher budget).
 * Rev bumps remount keys in WeatherFxStage.
 */
export const WEATHER_FX_GL_REV = 7;

export default function WeatherFxFull(props: WeatherFxProps) {
  return <WeatherFxLight {...props} quality="full" />;
}
