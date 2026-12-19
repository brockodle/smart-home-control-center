import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../lib/api';
import { KIOSK_MQ, useMediaQuery } from '../lib/useMediaQuery';
import {
  refreshGeolocation,
  setManualWeatherLocation,
  useWeatherGeoStatus,
  useWeatherSessionLocation,
} from '../lib/weatherLocation';

type GeocodeHit = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  label: string;
  admin1?: string;
  countryCode?: string;
};

type Props = {
  className?: string;
};

function LocateIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.75" />
      <circle cx="12" cy="12" r="7.25" stroke="currentColor" strokeWidth="1.75" />
      <path
        d="M12 2.5v2.75M12 18.75V21.5M2.5 12h2.75M18.75 12H21.5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function WeatherLocationControl({ className }: Props) {
  useWeatherSessionLocation();
  const geoStatus = useWeatherGeoStatus();
  const isKiosk = useMediaQuery(KIOSK_MQ);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<GeocodeHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const inputId = useId();
  const searchGen = useRef(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const busyGeo = geoStatus.phase === 'locating';

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    const gen = ++searchGen.current;
    setSearching(true);
    setError('');
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const data = await api<{ results?: GeocodeHit[] }>(
            `/api/weather/geocode?q=${encodeURIComponent(q)}`
          );
          if (gen !== searchGen.current) return;
          setHits(Array.isArray(data.results) ? data.results : []);
        } catch (err) {
          if (gen !== searchGen.current) return;
          setHits([]);
          setError(err instanceof Error ? err.message : 'Search failed');
        } finally {
          if (gen === searchGen.current) setSearching(false);
        }
      })();
    }, 450);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (!hits.length && !error) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) {
        setHits([]);
        setError('');
      }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [hits.length, error]);

  const pick = (hit: GeocodeHit) => {
    setManualWeatherLocation({
      latitude: hit.latitude,
      longitude: hit.longitude,
      label: hit.label || hit.name,
    });
    setQuery('');
    setHits([]);
    setError('');
  };

  const useMyLocation = async () => {
    setError('');
    if (isKiosk) {
      setError('This display has no GPS. Search a city, ZIP, or street address.');
      return;
    }
    const loc = await refreshGeolocation(true);
    if (!loc || loc.source !== 'geo') {
      setError('Couldn’t read a location from this device. Search a city, ZIP, or street address.');
      return;
    }
    setHits([]);
    setQuery('');
  };

  const showMenu = hits.length > 0 || searching || Boolean(error);

  return (
    <div
      className={['weather-location', 'weather-location--compact', className]
        .filter(Boolean)
        .join(' ')}
      ref={rootRef}
    >
      <div className="weather-location__row">
        <input
          id={inputId}
          className="weather-location__input"
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          placeholder={isKiosk ? 'Search city, ZIP, or address' : 'City, ZIP, or address'}
          aria-label="Search city, ZIP, or address"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {!isKiosk ? (
          <button
            type="button"
            className="weather-location__geo"
            aria-label={busyGeo ? 'Getting location…' : 'Use my location'}
            title={busyGeo ? 'Getting precise location…' : 'Use my location'}
            aria-busy={busyGeo}
            disabled={busyGeo}
            onClick={() => void useMyLocation()}
          >
            <LocateIcon />
          </button>
        ) : null}
      </div>

      {showMenu ? (
        <div className="weather-location__menu" role="listbox" aria-label="Location results">
          {searching ? <p className="muted weather-location__status">Searching…</p> : null}
          {error ? <p className="error weather-location__status">{error}</p> : null}
          {hits.length ? (
            <ul className="weather-location__hits">
              {hits.map((hit) => (
                <li key={`${hit.id}-${hit.latitude}-${hit.longitude}`}>
                  <button
                    type="button"
                    className="weather-location__hit"
                    role="option"
                    onClick={() => pick(hit)}
                  >
                    {hit.label || hit.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : query.trim().length >= 2 && !searching && !error ? (
            <p className="muted weather-location__status">No matches</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
