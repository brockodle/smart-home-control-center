import type { CSSProperties } from 'react';
import Button from '../Button';
import Loader from '../Loader';
import WeatherGlyph from './WeatherGlyph';
import { weatherCodeLabel } from '../../lib/weatherLabels';
import { dayTempThemeCssVars, dayTempThemeFromHiLo } from '../../lib/weatherAtmosphere';

export type WeatherDailyDetail = {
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

export type WeatherHourlyDetail = {
  time: string;
  weatherCode: number;
  precipProbability: number | null;
  temperature: number | null;
  windSpeed: number | null;
};

type Props = {
  open: boolean;
  mobile: boolean;
  pending: boolean;
  day: WeatherDailyDetail | null;
  hours: WeatherHourlyDetail[];
  unit: 'F' | 'C';
  onClose: () => void;
};

const WIND_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/** 8-point compass label from meteorological degrees. */
export function formatWindDir(deg: number | null | undefined): string {
  if (deg == null || !Number.isFinite(deg)) return '';
  const i = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return WIND_DIRS[i];
}

function formatDayTitle(isoDate: string): string {
  const d = new Date(`${isoDate}T12:00:00`);
  const today = new Date();
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  if (sameDay) return 'Today';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

function formatHourLabel(iso: string): string {
  const m = /T(\d{2})/.exec(iso);
  const hour = m ? Number(m[1]) : 12;
  const d = new Date();
  d.setHours(hour, 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: 'numeric' });
}

function formatPrecipIn(inches: number | null | undefined): string {
  if (inches == null || !Number.isFinite(inches)) return '—';
  if (inches < 0.01) return '0 in';
  return `${inches.toFixed(2)} in`;
}

export default function WeatherDayDrawer({
  open,
  mobile,
  pending,
  day,
  hours,
  unit,
  onClose,
}: Props) {
  const theme = day
    ? dayTempThemeFromHiLo(day.tempMax, day.tempMin, unit)
    : dayTempThemeFromHiLo(60, 50, 'F');
  const themeVars = dayTempThemeCssVars(theme) as CSSProperties;

  const mixed = Boolean(day?.condition.includes('·'));
  const skyCode = day?.skyCode ?? day?.conditionCode ?? 0;
  const glyphCode = mixed && day ? skyCode : day?.conditionCode ?? 0;
  const precipOverlay = mixed ? day?.precipKind ?? null : null;

  const windDir = formatWindDir(day?.windDirDeg);
  const windLabel =
    day?.windSpeedMax != null
      ? `${windDir ? `${windDir} ` : ''}${day.windSpeedMax} mph`
      : null;

  return (
    <aside
      className={[
        'weather-day-drawer',
        mobile ? 'weather-day-drawer--mobile' : 'weather-day-drawer--half',
        open ? 'weather-day-drawer--open' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={themeVars}
      aria-hidden={!open}
      aria-label={day ? `Forecast for ${formatDayTitle(day.date)}` : 'Day forecast'}
    >
      <div className="weather-day-drawer__chrome">
        <Button size="small" className="weather-day-drawer__close" onClick={onClose}>
          Close
        </Button>
      </div>

      {pending ? (
        <div className="weather-day-drawer__mask">
          <Loader label="Loading day…" />
        </div>
      ) : null}

      {day && !pending ? (
        <div className="weather-day-drawer__scroll">
          <header className="weather-day-drawer__header">
            <span className="weather-day-drawer__hero-slot">
              <WeatherGlyph
                code={glyphCode}
                precip={precipOverlay}
                size={72}
                className="weather-day-drawer__hero-icon"
              />
            </span>
            <div className="weather-day-drawer__titles">
              <h2 className="weather-day-drawer__title">{formatDayTitle(day.date)}</h2>
              <p className="weather-day-drawer__condition">{day.condition}</p>
            </div>
          </header>

          <div className="weather-day-drawer__stats">
            <span className="weather-day-drawer__stat">
              <span className="weather-day-drawer__stat-label">High</span>
              <span className="weather-day-drawer__stat-value">{day.tempMax}°</span>
            </span>
            <span className="weather-day-drawer__stat">
              <span className="weather-day-drawer__stat-label">Low</span>
              <span className="weather-day-drawer__stat-value weather-day-drawer__stat-value--low">
                {day.tempMin}°
              </span>
            </span>
            {windLabel ? (
              <span className="weather-day-drawer__stat">
                <span className="weather-day-drawer__stat-label">Wind</span>
                <span className="weather-day-drawer__stat-value weather-day-drawer__stat-value--wind">
                  {windLabel}
                </span>
              </span>
            ) : null}
            {day.precipProbability != null ? (
              <span className="weather-day-drawer__stat">
                <span className="weather-day-drawer__stat-label">Precip</span>
                <span className="weather-day-drawer__stat-value weather-day-drawer__stat-value--precip">
                  {day.precipProbability}%
                </span>
              </span>
            ) : null}
            {day.precipSumIn != null ? (
              <span className="weather-day-drawer__stat">
                <span className="weather-day-drawer__stat-label">Amount</span>
                <span className="weather-day-drawer__stat-value weather-day-drawer__stat-value--precip">
                  {formatPrecipIn(day.precipSumIn)}
                </span>
              </span>
            ) : null}
          </div>

          <h3 className="weather-day-drawer__section-title">Hourly</h3>
          {hours.length ? (
            <ul className="weather-day-drawer__hours">
              {hours.map((h) => (
                <li key={h.time} className="weather-day-drawer__hour">
                  <span className="weather-day-drawer__hour-time">{formatHourLabel(h.time)}</span>
                  <WeatherGlyph code={h.weatherCode} size={28} className="weather-day-drawer__hour-icon" />
                  <span className="weather-day-drawer__hour-cond" title={weatherCodeLabel(h.weatherCode)}>
                    {weatherCodeLabel(h.weatherCode)}
                  </span>
                  <span className="weather-day-drawer__hour-temp">
                    {h.temperature != null ? `${h.temperature}°` : '—'}
                  </span>
                  <span className="weather-day-drawer__hour-wind">
                    {h.windSpeed != null ? `${h.windSpeed}` : ''}
                  </span>
                  <span className="weather-day-drawer__hour-precip">
                    {h.precipProbability != null && h.precipProbability > 0
                      ? `${h.precipProbability}%`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="weather-day-drawer__empty muted">Hourly detail unavailable for this day.</p>
          )}
        </div>
      ) : null}
    </aside>
  );
}
