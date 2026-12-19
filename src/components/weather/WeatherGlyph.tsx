import { withAppBase } from '../../lib/appBase';

/** Per-condition bronze icons (hub-tile style &lt;img&gt;), sliced from the sprite sheet. */

type PrecipOverlay = 'drizzle' | 'rain' | 'snow' | 'storm' | null | undefined;

export type GlyphId =
  | 'clear'
  | 'cloudy'
  | 'partly'
  | 'rain'
  | 'storm'
  | 'snow'
  | 'fog'
  | 'wind';

type Props = {
  code: number;
  className?: string;
  size?: number;
  /** Optional precip overlay for mixed days (partly sunny + rain chance). */
  precip?: PrecipOverlay;
};

export function glyphIdFromWeather(code: number, precip?: PrecipOverlay): GlyphId {
  if (precip === 'storm' || code >= 95) return 'storm';
  if (precip === 'snow' || (code >= 71 && code <= 77) || (code >= 85 && code <= 86)) return 'snow';
  if (
    precip === 'rain' ||
    precip === 'drizzle' ||
    (code >= 51 && code <= 67) ||
    (code >= 80 && code <= 82)
  ) {
    return 'rain';
  }
  if (code === 45 || code === 48) return 'fog';
  if (code === 3) return 'cloudy';
  if (code === 1 || code === 2) return 'partly';
  if (code === 0) return 'clear';
  return 'cloudy';
}

function iconSrc(id: GlyphId): string {
  // Cache-bust when assets are re-sliced
  return withAppBase(`/weather-icons/${id}.webp?v=20261201`);
}

export default function WeatherGlyph({ code, className = '', size = 28, precip }: Props) {
  const id = glyphIdFromWeather(code, precip);
  return (
    <img
      className={`weather-glyph weather-glyph--icon weather-glyph--${id}${className ? ` ${className}` : ''}`}
      src={iconSrc(id)}
      width={size}
      height={size}
      alt=""
      decoding="async"
      loading="eager"
      draggable={false}
      data-wx-glyph={id}
      aria-hidden
    />
  );
}
