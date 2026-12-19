import { Router } from 'express';
import { clientIpFromRequest, isPrivateLanAddress } from '../lib/clientNetwork.js';
import {
  geocodeWeatherQuery,
  getLocalWeather,
  getWeatherBundle,
  parseWeatherCoords,
  reverseGeocodeWeather,
} from '../lib/openMeteo.js';

export const weatherRouter = Router();

function coordsFromQuery(query: Record<string, unknown>) {
  return parseWeatherCoords(query.lat ?? query.latitude, query.lon ?? query.longitude);
}

weatherRouter.get('/client-network', (req, res) => {
  const ip = clientIpFromRequest(req);
  res.json({
    onPrivateLan: isPrivateLanAddress(ip),
    // ip omitted from response — not needed by clients; keeps logs cleaner if proxied.
  });
});

weatherRouter.get('/', async (req, res) => {
  try {
    const override = coordsFromQuery(req.query as Record<string, unknown>);
    const data = await getLocalWeather(override);
    if (!data) {
      res.json({
        label: null,
        temperature: null,
        unit: null,
        condition: null,
        conditionCode: null,
        source: null,
      });
      return;
    }
    res.json({
      label: data.label,
      temperature: data.temperature,
      unit: data.unit,
      condition: data.condition,
      conditionCode: data.conditionCode,
      source: data.source,
      isDay: data.isDay,
      sunrise: data.sunrise,
      sunset: data.sunset,
    });
  } catch (err) {
    console.error('Weather error:', err);
    res.status(500).json({ error: 'Weather unavailable' });
  }
});

weatherRouter.get('/forecast', async (req, res) => {
  try {
    const override = coordsFromQuery(req.query as Record<string, unknown>);
    const force = String(req.query.force || '') === '1' || String(req.query.force || '') === 'true';
    const bundle = await getWeatherBundle(force, override);
    if (!bundle) {
      res.json({ available: false, location: null, current: null, daily: [], hourly: [] });
      return;
    }
    res.json({
      available: true,
      location: bundle.location,
      current: bundle.current,
      daily: bundle.daily,
      hourly: bundle.hourly,
      fetchedAt: bundle.fetchedAt,
    });
  } catch (err) {
    console.error('Weather forecast error:', err);
    res.status(500).json({ error: 'Weather forecast unavailable' });
  }
});

weatherRouter.get('/geocode', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const hits = await geocodeWeatherQuery(q);
    res.json({ query: q.trim(), results: hits });
  } catch (err) {
    console.error('Weather geocode error:', err);
    res.status(500).json({ error: 'Geocode unavailable' });
  }
});

weatherRouter.get('/geocode/reverse', async (req, res) => {
  try {
    const coords = coordsFromQuery(req.query as Record<string, unknown>);
    if (!coords) {
      res.status(400).json({ error: 'lat and lon required' });
      return;
    }
    const label = await reverseGeocodeWeather(coords.latitude, coords.longitude);
    res.json({
      latitude: coords.latitude,
      longitude: coords.longitude,
      label,
    });
  } catch (err) {
    console.error('Weather reverse geocode error:', err);
    res.status(500).json({ error: 'Reverse geocode unavailable' });
  }
});
