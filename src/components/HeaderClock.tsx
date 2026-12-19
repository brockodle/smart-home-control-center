import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import WeatherGlyph from './weather/WeatherGlyph';
import { formatWeatherSimLabel, useDevDebug } from '../lib/devDebug';
import { useHeaderWeather } from '../lib/headerWeather';
import { appPath } from '../lib/trailingSlash';
import { MOBILE_MQ, useMediaQuery } from '../lib/useMediaQuery';
import { useWeatherSessionLocation } from '../lib/weatherLocation';

type Props = {
  className?: string;
};

function formatTime(d: Date): string {
  return d.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatDate(d: Date, compact: boolean): string {
  if (compact) {
    // Weekday + month/day — readable once the section title is gone.
    return d.toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  }
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function shortPlace(label: string | null | undefined): string {
  if (!label) return '';
  const trimmed = label.trim();
  if (!trimmed || trimmed === 'Current location' || trimmed === 'Custom location') return '';
  // City only in the bar — state/country live on the weather screen.
  const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
  return parts[0] || trimmed;
}

export default function HeaderClock({ className = '' }: Props) {
  const navigate = useNavigate();
  const [now, setNow] = useState(() => new Date());
  const weather = useHeaderWeather();
  const sessionLoc = useWeatherSessionLocation();
  const debug = useDevDebug();
  const isMobile = useMediaQuery(MOBILE_MQ);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const classes = ['header-clock', isMobile ? 'header-clock--compact' : '', className]
    .filter(Boolean)
    .join(' ');
  const dateLabel = formatDate(now, isMobile);
  const timeLabel = formatTime(now);
  const sim = debug.weatherSim;
  const temperature = sim?.temperature ?? weather?.temperature ?? null;
  const unit = sim?.unit ?? weather?.unit ?? 'F';
  const conditionCode = sim?.conditionCode ?? weather?.conditionCode ?? -1;
  const place = shortPlace(sessionLoc?.label);
  const tempText =
    temperature != null && Number.isFinite(temperature)
      ? `${Math.round(temperature)}°${unit}`
      : sim
        ? formatWeatherSimLabel(sim)
        : weather?.label || null;
  const weatherAria = [tempText, place].filter(Boolean).join(' · ');

  return (
    <div className={classes}>
      <time dateTime={now.toISOString()} title={[dateLabel, timeLabel].join(' · ')}>
        <span className="header-clock__date">{dateLabel}</span>
        <span className="header-clock__sep" aria-hidden>
          ·
        </span>
        <span className="header-clock__time">{timeLabel}</span>
      </time>
      {tempText ? (
        <>
          <span className="header-clock__sep header-clock__sep--weather" aria-hidden>
            ·
          </span>
          <button
            type="button"
            className={`header-clock__weather${sim ? ' header-clock__weather--sim' : ''}`}
            title={sim ? 'Debug weather sim — open weather' : 'Open weather'}
            aria-label={`Weather ${weatherAria}`}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              navigate(appPath('/smart/weather'));
            }}
          >
            {conditionCode >= 0 ? (
              <WeatherGlyph code={conditionCode} size={20} className="header-clock__glyph" />
            ) : null}
            <span className="header-clock__temp">{tempText}</span>
            {place ? <span className="header-clock__place">{place}</span> : null}
          </button>
        </>
      ) : null}
    </div>
  );
}
