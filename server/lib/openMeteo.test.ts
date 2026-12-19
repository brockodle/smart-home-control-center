import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fetchOpenMeteoResilient,
  fetchOpenMeteoViaIp,
  formatWeatherLabel,
  getPreferredOpenMeteoIpForTests,
  getWeatherBundle,
  inferIsDayFromSun,
  parseWeatherCoords,
  resetPreferredOpenMeteoIpForTests,
  summarizeDayFromHourly,
  weatherCodeLabel,
  weatherLocationKey,
  type HourlySlice,
} from './openMeteo.js';

describe('weatherCodeLabel', () => {
  it('maps common WMO codes with intensity', () => {
    assert.equal(weatherCodeLabel(0), 'Clear');
    assert.equal(weatherCodeLabel(2), 'Partly cloudy');
    assert.equal(weatherCodeLabel(61), 'Light rain');
    assert.equal(weatherCodeLabel(65), 'Heavy rain');
    assert.equal(weatherCodeLabel(95), 'Thunderstorm');
  });
});

describe('formatWeatherLabel', () => {
  it('rounds and includes the unit letter', () => {
    assert.equal(formatWeatherLabel(71.6, 'F'), '72°F');
    assert.equal(formatWeatherLabel(21.2, 'C'), '21°C');
  });

  it('includes condition when provided', () => {
    assert.equal(formatWeatherLabel(72.4, 'F', 'Partly cloudy'), '72°F · Partly cloudy');
  });
});

describe('inferIsDayFromSun', () => {
  it('is day between sunrise and sunset', () => {
    assert.equal(
      inferIsDayFromSun('2026-09-03T06:30:00', '2026-09-03T19:45:00', new Date('2026-09-03T14:00:00')),
      true
    );
    assert.equal(
      inferIsDayFromSun('2026-09-03T06:30:00', '2026-09-03T19:45:00', new Date('2026-09-03T22:00:00')),
      false
    );
  });
});

describe('summarizeDayFromHourly', () => {
  function hour(date: string, h: number, code: number, precip: number | null = null): HourlySlice {
    return {
      time: `${date}T${String(h).padStart(2, '0')}:00`,
      weatherCode: code,
      precipProbability: precip,
      temperature: null,
      windSpeed: null,
    };
  }

  it('keeps a clear day as sunny', () => {
    const date = '2026-09-03';
    const hours = [7, 9, 11, 13, 15, 17].map((h) => hour(date, h, 0, 5));
    const s = summarizeDayFromHourly(date, hours, 0, 5);
    assert.equal(s.skyCode, 0);
    assert.equal(s.precipKind, null);
    assert.match(s.condition, /Sunny|Clear/i);
  });

  it('combines partly cloudy sky with rain chance', () => {
    const date = '2026-09-04';
    const hours = [
      hour(date, 8, 2, 20),
      hour(date, 10, 2, 35),
      hour(date, 12, 2, 45),
      hour(date, 14, 80, 55),
      hour(date, 16, 2, 40),
      hour(date, 18, 1, 25),
    ];
    const s = summarizeDayFromHourly(date, hours, 80, 55);
    assert.equal(s.skyCode, 2);
    assert.equal(s.precipKind, 'rain');
    assert.match(s.condition, /Partly cloudy/i);
    assert.match(s.condition, /rain|showers/i);
  });

  it('labels mostly rainy days without redundant sky prefix', () => {
    const date = '2026-09-05';
    const hours = [8, 10, 12, 14, 16, 18].map((h) => hour(date, h, 63, 80));
    const s = summarizeDayFromHourly(date, hours, 63, 80);
    assert.equal(s.precipKind, 'rain');
    assert.equal(s.condition, 'Rain');
  });
});

describe('parseWeatherCoords', () => {
  it('accepts finite lat/lon in range', () => {
    assert.deepEqual(parseWeatherCoords('34.05', '-118.25'), {
      latitude: 34.05,
      longitude: -118.25,
    });
  });

  it('rejects out-of-range or non-numeric values', () => {
    assert.equal(parseWeatherCoords('91', '0'), null);
    assert.equal(parseWeatherCoords('0', '200'), null);
    assert.equal(parseWeatherCoords('abc', '1'), null);
  });
});

describe('weatherLocationKey', () => {
  it('rounds to thousandths for cache buckets', () => {
    assert.equal(
      weatherLocationKey({ latitude: 34.0522, longitude: -118.2437 }),
      '34.052,-118.244'
    );
  });
});

describe('fetchOpenMeteo failover', () => {
  it('fetches forecast via a pinned healthy mirror IP', async () => {
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=34.05&longitude=-118.24&current=temperature_2m,weather_code&timezone=auto';
    const res = await fetchOpenMeteoViaIp(url, '167.114.211.86', 10_000);
    assert.equal(res.ok, true);
    const body = (await res.json()) as { current?: { temperature_2m?: number } };
    assert.equal(typeof body.current?.temperature_2m, 'number');
  });

  it('resilient fetch returns current conditions (DNS or IP failover)', async () => {
    resetPreferredOpenMeteoIpForTests();
    const url =
      'https://api.open-meteo.com/v1/forecast?latitude=34.05&longitude=-118.24&current=temperature_2m,weather_code&timezone=auto';
    const res = await fetchOpenMeteoResilient(url, {
      primaryTimeoutMs: 3_000,
      fallbackTimeoutMs: 10_000,
    });
    assert.equal(res.ok, true);
    const body = (await res.json()) as { current?: { temperature_2m?: number } };
    assert.equal(typeof body.current?.temperature_2m, 'number');
    // Sticky IP is only set when failover path wins; either way is fine.
    const sticky = getPreferredOpenMeteoIpForTests();
    if (sticky) assert.match(sticky, /^\d+\.\d+\.\d+\.\d+$/);
  });

  it('getWeatherBundle returns daily forecast for LA coords', async () => {
    const bundle = await getWeatherBundle(true, {
      latitude: 34.0522,
      longitude: -118.2437,
    });
    assert.ok(bundle, 'expected weather bundle');
    assert.equal(typeof bundle!.current.temperature, 'number');
    assert.ok((bundle!.daily?.length || 0) >= 1);
    assert.equal(bundle!.current.source, 'open-meteo');
  });
});
