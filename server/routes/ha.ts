import fs from 'node:fs';
import { Router } from 'express';
import { CONFIG_PATH, config } from '../config.js';
import { upstreamJson } from '../lib/http.js';
import { haHeaders } from '../lib/haAuth.js';
import {
  clampImageQuality,
  clampImageWidth,
  optimizeImageBuffer,
} from '../lib/imageOptimize.js';
import { enrichHaEntitiesWithAdbApps } from '../android-tv/androidTvForegroundApp.js';
import { enrichHaEntitiesWithRokuApps } from '../roku/rokuActiveAppEnrichment.js';
import { enrichHaEntitiesWithJellyfinSessions } from '../lib/jellyfinHaEnrichment.js';
import { refreshHomeCinemaNowPlaying } from '../lib/homeCinemaNowPlaying.js';
import {
  entityFromExternalNowPlaying,
  getExternalNowPlaying,
  HOME_CINEMA_ENTITY_ID,
  type ExternalNowPlayingEntity,
} from '../lib/externalNowPlaying.js';

export const haRouter = Router();

const headers = haHeaders;

haRouter.use((_req, res, next) => {
  if (!config.ha.token) {
    res.status(503).json({ error: 'Set HA_TOKEN in .env' });
    return;
  }
  next();
});

haRouter.get('/states', async (_req, res) => {
  const r = await upstreamJson(`${config.ha.url}/api/states`, { headers: headers() });
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

haRouter.get('/states/:entityId', async (req, res) => {
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(req.params.entityId)}`, {
    headers: headers(),
  });
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

haRouter.post('/services/:domain/:service', async (req, res) => {
  const { domain, service } = req.params;
  const r = await upstreamJson(
    `${config.ha.url}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`,
    { method: 'POST', headers: headers(), body: JSON.stringify(req.body ?? {}) }
  );
  res.status(r.status).json(r.data ?? { error: r.error || r.text });
});

const DEFAULT_ENTITY_DOMAINS = [
  'light',
  'scene',
  'switch',
  'input_boolean',
  'fan',
  'cover',
  'climate',
  'lock',
  'media_player',
  'remote',
  'camera',
  'humidifier',
  'vacuum',
  'lawn_mower',
  'siren',
  'valve',
  'water_heater',
  // Camera accessory domains (battery, events, volume, motion toggles)
  'sensor',
  'event',
  'binary_sensor',
  'number',
];

type HaEntityRaw = {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
  last_changed?: string;
  last_updated?: string;
};

function haEntityFromCinema(cinema: ExternalNowPlayingEntity) {
  return {
    entity_id: cinema.entity_id,
    state: cinema.state,
    name: cinema.name,
    domain: 'media_player' as const,
    unavailable: false,
    attributes: {
      friendly_name: cinema.attributes.friendly_name,
      brightness: undefined,
      supported_features: cinema.attributes.supported_features,
      current_temperature: undefined,
      temperature: undefined,
      hvac_modes: undefined,
      hvac_mode: cinema.state,
      current_position: undefined,
      volume_level: undefined,
      is_volume_muted: undefined,
      media_title: cinema.attributes.media_title,
      media_artist: cinema.attributes.media_artist,
      media_album_name: cinema.attributes.media_album_name,
      media_album_artist: undefined,
      media_series_title: cinema.attributes.media_series_title,
      media_season: cinema.attributes.media_season,
      media_episode: cinema.attributes.media_episode,
      media_episode_title: cinema.attributes.media_episode_title,
      media_channel: undefined,
      media_duration: cinema.attributes.media_duration,
      media_position: cinema.attributes.media_position,
      media_position_updated_at: cinema.attributes.media_position_updated_at,
      media_content_type: cinema.attributes.media_content_type,
      media_content_id: cinema.attributes.media_content_id,
      media_image_url: undefined,
      app_name: cinema.attributes.app_name,
      app_id: cinema.attributes.app_id,
      source: cinema.attributes.source,
      source_list: undefined,
      entity_picture: cinema.attributes.entity_picture,
      brand: undefined,
      model_name: undefined,
      unit_of_measurement: undefined,
      device_class: cinema.attributes.device_class || 'tv',
      event_type: undefined,
      min: undefined,
      max: undefined,
      step: undefined,
      hc_overview: cinema.attributes.hc_overview,
      hc_episode_overview: cinema.attributes.hc_episode_overview,
      hc_year: cinema.attributes.hc_year,
      hc_tmdb_id: cinema.attributes.hc_tmdb_id,
      hc_tvdb_id: cinema.attributes.hc_tvdb_id,
      hc_imdb_id: cinema.attributes.hc_imdb_id,
      hc_backdrop_url: cinema.attributes.hc_backdrop_url,
      hc_logo_url: cinema.attributes.hc_logo_url,
      hc_episode_still_url: cinema.attributes.hc_episode_still_url,
      hc_poster_url: cinema.attributes.hc_poster_url,
      hc_genres: cinema.attributes.hc_genres,
      hc_rating: cinema.attributes.hc_rating,
      hc_tagline: cinema.attributes.hc_tagline,
      hc_path: cinema.attributes.hc_path,
      hc_root: cinema.attributes.hc_root,
      hc_session_id: cinema.attributes.hc_session_id,
      hc_last_title: cinema.attributes.hc_last_title,
      hc_ending: cinema.attributes.hc_ending,
      hc_remaining_sec: cinema.attributes.hc_remaining_sec,
    },
    last_changed: undefined as string | undefined,
    last_updated: undefined as string | undefined,
  };
}

async function injectHomeCinemaEntity<T extends { entity_id: string }>(
  entities: T[]
): Promise<void> {
  try {
    const cinema = await refreshHomeCinemaNowPlaying();
    if (!cinema) return;
    const row = haEntityFromCinema(cinema) as unknown as T;
    const idx = entities.findIndex((e) => e.entity_id.startsWith('home_cinema:'));
    if (idx >= 0) entities[idx] = row;
    else entities.push(row);
  } catch {
    /* best-effort */
  }
}

/** List entities by domain (auto-discover for Smart Home UI). */
haRouter.get('/entities', async (req, res) => {
  const domains = String(req.query.domains || DEFAULT_ENTITY_DOMAINS.join(','))
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);
  const includeUnavailableParam = String(req.query.includeUnavailable || '');
  const includeUnavailable =
    includeUnavailableParam === '1' || includeUnavailableParam === 'true';
  // Soft-include light/camera even when unavailable so broken Nest/Matter devices stay visible.
  const softUnavailableDomains = new Set(['light', 'camera']);
  const r = await upstreamJson(`${config.ha.url}/api/states`, { headers: headers() });
  if (!r.ok || !Array.isArray(r.data)) {
    if (domains.includes('media_player')) {
      const cinemaOnly: ReturnType<typeof haEntityFromCinema>[] = [];
      await injectHomeCinemaEntity(cinemaOnly);
      if (cinemaOnly.length) {
        res.json({
          count: cinemaOnly.length,
          countsByDomain: { media_player: { total: cinemaOnly.length, unavailable: 0 } },
          entities: cinemaOnly,
          haUnavailable: true,
        });
        return;
      }
    }
    const hint =
      r.status === 403
        ? 'Home Assistant returned 403 — this Pi may be IP-banned. On the HA host, clear config/ip_bans.yaml and restart HA, then recreate HA_TOKEN if needed.'
        : undefined;
    res.status(r.status || 502).json({
      error: r.error || r.text || 'ha_unavailable',
      hint,
      status: r.status,
    });
    return;
  }
  const allInDomains = (r.data as HaEntityRaw[]).filter((e) =>
    domains.includes(e.entity_id.split('.')[0])
  );
  const countsByDomain: Record<string, { total: number; unavailable: number }> = {};
  for (const e of allInDomains) {
    const domain = e.entity_id.split('.')[0];
    const bucket = countsByDomain[domain] || { total: 0, unavailable: 0 };
    bucket.total += 1;
    if (e.state === 'unavailable' || e.state === 'unknown') bucket.unavailable += 1;
    countsByDomain[domain] = bucket;
  }
  const entities = allInDomains
    .filter((e) => {
      const domain = e.entity_id.split('.')[0];
      const bad = e.state === 'unavailable' || e.state === 'unknown';
      if (!bad) return true;
      if (includeUnavailable) return true;
      return softUnavailableDomains.has(domain);
    })
    .map((e) => {
      const attrs = e.attributes || {};
      return {
        entity_id: e.entity_id,
        state: e.state,
        name: (attrs.friendly_name as string) || e.entity_id,
        domain: e.entity_id.split('.')[0],
        unavailable: e.state === 'unavailable' || e.state === 'unknown',
        attributes: {
          friendly_name: attrs.friendly_name,
          brightness: attrs.brightness,
          supported_features: attrs.supported_features,
          current_temperature: attrs.current_temperature,
          temperature: attrs.temperature,
          hvac_modes: attrs.hvac_modes,
          hvac_mode: attrs.hvac_mode || e.state,
          current_position: attrs.current_position,
          volume_level: attrs.volume_level,
          is_volume_muted: attrs.is_volume_muted,
          media_title: attrs.media_title,
          media_artist: attrs.media_artist,
          media_album_name: attrs.media_album_name,
          media_album_artist: attrs.media_album_artist,
          media_series_title: attrs.media_series_title,
          media_season: attrs.media_season,
          media_episode: attrs.media_episode,
          media_episode_title: attrs.media_episode_title,
          media_channel: attrs.media_channel,
          media_duration: attrs.media_duration,
          media_position: attrs.media_position,
          media_position_updated_at: attrs.media_position_updated_at,
          media_content_type: attrs.media_content_type,
          media_content_id: attrs.media_content_id,
          media_image_url: attrs.media_image_url,
          app_name: attrs.app_name,
          app_id: attrs.app_id,
          source: attrs.source,
          source_list: attrs.source_list,
          entity_picture: attrs.entity_picture || attrs.media_image_url,
          brand: attrs.brand,
          model_name: attrs.model_name,
          unit_of_measurement: attrs.unit_of_measurement,
          device_class: attrs.device_class,
          event_type: attrs.event_type,
          min: attrs.min,
          max: attrs.max,
          step: attrs.step,
          hc_overview: attrs.hc_overview,
          hc_episode_overview: attrs.hc_episode_overview,
          hc_year: attrs.hc_year,
          hc_tmdb_id: attrs.hc_tmdb_id,
          hc_tvdb_id: attrs.hc_tvdb_id,
          hc_imdb_id: attrs.hc_imdb_id,
          hc_backdrop_url: attrs.hc_backdrop_url,
          hc_logo_url: attrs.hc_logo_url,
          hc_episode_still_url: attrs.hc_episode_still_url,
          hc_poster_url: attrs.hc_poster_url,
          hc_genres: attrs.hc_genres,
          hc_rating: attrs.hc_rating,
          hc_tagline: attrs.hc_tagline,
          hc_path: attrs.hc_path,
          hc_root: attrs.hc_root,
        },
        last_changed: e.last_changed,
        last_updated: e.last_updated,
      };
    })
    .sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  // Cast / HomeKit often leave app_* blank while a native TV app is open.
  if (domains.includes('media_player')) {
    await enrichHaEntitiesWithAdbApps(entities);
    await enrichHaEntitiesWithRokuApps(entities);
    await enrichHaEntitiesWithJellyfinSessions(entities);
    await injectHomeCinemaEntity(entities);
  }
  res.json({ count: entities.length, countsByDomain, entities });
});

/** Proxy HA entity_picture (album art / cast thumbnail), resized via imageOptimize. */
haRouter.get('/entity-picture/:entityId', async (req, res) => {
  const entityId = req.params.entityId;
  const width = clampImageWidth(req.query.w ?? req.query.width, 480);
  const quality = clampImageQuality(req.query.q ?? req.query.quality, 72);

  const sendOptimized = async (input: Buffer, sourceKey: string, fallbackType: string) => {
    const optimized = await optimizeImageBuffer(input, sourceKey, { width, quality });
    res.setHeader(
      'Content-Type',
      optimized.contentType === 'application/octet-stream'
        ? fallbackType
        : optimized.contentType
    );
    // Identity changes via ?v=; allow short browser cache of a given art frame.
    res.setHeader('Cache-Control', 'private, max-age=120');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  };

  // Synthetic Home Cinema NP entities are not in HA — serve poster from the snapshot.
  if (entityId.startsWith('home_cinema:')) {
    let picture: string | undefined;
    const snapEnt = entityFromExternalNowPlaying(getExternalNowPlaying(), { includeIdle: true });
    if (snapEnt && (snapEnt.entity_id === entityId || entityId === HOME_CINEMA_ENTITY_ID || entityId === 'home_cinema:active')) {
      picture =
        (typeof snapEnt.attributes?.entity_picture === 'string' &&
          snapEnt.attributes.entity_picture) ||
        (typeof snapEnt.attributes?.hc_poster_url === 'string' &&
          snapEnt.attributes.hc_poster_url) ||
        undefined;
    }
    if (!picture) {
      res.status(404).json({ error: 'no_picture' });
      return;
    }
    try {
      const upstream = await fetch(picture, { signal: AbortSignal.timeout(10000) });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: await upstream.text() });
        return;
      }
      const input = Buffer.from(await upstream.arrayBuffer());
      await sendOptimized(
        input,
        `hc:${entityId}:${picture}`,
        upstream.headers.get('content-type') || 'image/jpeg'
      );
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  const st = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: headers(),
  });
  if (!st.ok || !st.data || typeof st.data !== 'object') {
    res.status(st.status || 404).json({ error: st.error || 'not_found' });
    return;
  }
  const picture = (st.data as HaEntityRaw).attributes?.entity_picture;
  if (typeof picture !== 'string' || !picture) {
    res.status(404).json({ error: 'no_picture' });
    return;
  }
  const url = picture.startsWith('http') ? picture : `${config.ha.url}${picture}`;
  try {
    const upstream = await fetch(url, {
      headers: { Authorization: `Bearer ${config.ha.token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ error: await upstream.text() });
      return;
    }
    const input = Buffer.from(await upstream.arrayBuffer());
    await sendOptimized(
      input,
      `ha:${entityId}:${picture}`,
      upstream.headers.get('content-type') || 'image/jpeg'
    );
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Map streaming provider display names → common Android TV / Cast source labels. */
const PROVIDER_SOURCE_ALIASES: Record<string, string[]> = {
  netflix: ['Netflix', 'netflix'],
  'disney plus': ['Disney+', 'Disney Plus', 'disney'],
  'disney+': ['Disney+', 'Disney Plus', 'disney'],
  hulu: ['Hulu', 'hulu'],
  'amazon prime video': ['Prime Video', 'Amazon Prime Video', 'Amazon Video', 'prime'],
  'prime video': ['Prime Video', 'Amazon Prime Video', 'prime'],
  youtube: ['YouTube', 'youtube'],
  'youtube tv': ['YouTube TV', 'YouTube'],
  max: ['Max', 'HBO Max', 'hbomax'],
  'hbo max': ['Max', 'HBO Max', 'hbomax'],
  'apple tv': ['Apple TV', 'Apple TV+', 'appletv'],
  'apple tv plus': ['Apple TV', 'Apple TV+', 'appletv'],
  'apple tv+': ['Apple TV', 'Apple TV+', 'appletv'],
  'paramount plus': ['Paramount+', 'Paramount Plus', 'paramount'],
  'paramount+': ['Paramount+', 'Paramount Plus', 'paramount'],
  peacock: ['Peacock', 'peacock'],
  jellyfin: ['Jellyfin', 'jellyfin'],
  plex: ['Plex', 'plex'],
};

function providerAliases(name: string): string[] {
  const key = name.trim().toLowerCase();
  return PROVIDER_SOURCE_ALIASES[key] || [name.trim()];
}

/**
 * Launch a streaming app on the cast/Android TV media_player.
 * Opens the app (not a title deep-link). Tries select_source, then play_media app.
 */
function defaultCastTarget(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as {
      homeAssistant?: { castTargetEntityId?: string; mediaPlayers?: string[] };
    };
    return (
      raw.homeAssistant?.castTargetEntityId ||
      raw.homeAssistant?.mediaPlayers?.[0] ||
      'media_player.game_room_rivendell'
    );
  } catch {
    return 'media_player.game_room_rivendell';
  }
}

haRouter.post('/cast/launch', async (req, res) => {
  const providerName = String(req.body?.providerName || req.body?.appId || '').trim();
  const entityId = String(req.body?.entityId || defaultCastTarget()).trim();

  if (!providerName) {
    res.status(400).json({ ok: false, error: 'providerName required' });
    return;
  }
  if (!entityId.startsWith('media_player.')) {
    res.status(400).json({ ok: false, error: 'entityId must be media_player.*' });
    return;
  }

  const aliases = providerAliases(providerName);

  // Prefer matching an entry from the player's source_list when available
  const st = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: headers(),
  });
  const sourceList = Array.isArray((st.data as HaEntityRaw | undefined)?.attributes?.source_list)
    ? ((st.data as HaEntityRaw).attributes!.source_list as string[])
    : [];
  const matchedSource =
    sourceList.find((s) => aliases.some((a) => s.toLowerCase() === a.toLowerCase())) ||
    sourceList.find((s) =>
      aliases.some((a) => s.toLowerCase().includes(a.toLowerCase()) || a.toLowerCase().includes(s.toLowerCase()))
    ) ||
    aliases[0];

  const select = await upstreamJson(
    `${config.ha.url}/api/services/media_player/select_source`,
    {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ entity_id: entityId, source: matchedSource }),
    }
  );
  if (select.ok) {
    res.json({ ok: true, method: 'select_source', entityId, source: matchedSource });
    return;
  }

  // Fallback: Cast / Android TV play_media as app
  for (const appId of aliases) {
    const play = await upstreamJson(`${config.ha.url}/api/services/media_player/play_media`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        entity_id: entityId,
        media_content_id: appId,
        media_content_type: 'app',
      }),
    });
    if (play.ok) {
      res.json({ ok: true, method: 'play_media', entityId, source: appId });
      return;
    }
  }

  res.status(502).json({
    ok: false,
    method: null,
    entityId,
    source: matchedSource,
    error: select.error || select.text || 'cast_launch_failed',
  });
});

/** Still JPEG snapshot (resized WebP via imageOptimize). */
haRouter.get('/camera/:entityId/snapshot', async (req, res) => {
  const entityId = req.params.entityId;
  if (!entityId.startsWith('camera.')) {
    res.status(400).json({ error: 'entityId must be camera.*' });
    return;
  }
  const width = clampImageWidth(req.query.w ?? req.query.width, 480);
  const quality = clampImageQuality(req.query.q ?? req.query.quality, 70);
  try {
    const upstream = await fetch(`${config.ha.url}/api/camera_proxy/${encodeURIComponent(entityId)}`, {
      headers: { Authorization: `Bearer ${config.ha.token}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).json({ error: await upstream.text() });
      return;
    }
    const input = Buffer.from(await upstream.arrayBuffer());
    const optimized = await optimizeImageBuffer(input, `ha-cam:${entityId}`, { width, quality });
    res.setHeader(
      'Content-Type',
      optimized.contentType === 'application/octet-stream'
        ? upstream.headers.get('content-type') || 'image/jpeg'
        : optimized.contentType
    );
    res.setHeader('Cache-Control', 'private, max-age=30');
    if (optimized.fromCache) res.setHeader('X-Image-Cache', 'HIT');
    res.send(optimized.buffer);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Live MJPEG stream (multipart) — pipe through so <img> can consume it */
haRouter.get('/camera/:entityId/stream', async (req, res) => {
  const entityId = req.params.entityId;
  if (!entityId.startsWith('camera.')) {
    res.status(400).json({ error: 'entityId must be camera.*' });
    return;
  }

  const controller = new AbortController();
  const onClose = () => controller.abort();
  req.on('close', onClose);

  try {
    const upstream = await fetch(
      `${config.ha.url}/api/camera_proxy_stream/${encodeURIComponent(entityId)}`,
      {
        headers: { Authorization: `Bearer ${config.ha.token}` },
        signal: controller.signal,
      }
    );
    if (!upstream.ok || !upstream.body) {
      res.status(upstream.status).json({ error: (await upstream.text()) || 'stream_failed' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'multipart/x-mixed-replace;boundary=ffmpeg');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Connection', 'close');
    res.setHeader('X-Accel-Buffering', 'no');

    const reader = upstream.body.getReader();
    const pump = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value))) {
          await new Promise<void>((resolve) => res.once('drain', resolve));
        }
      }
      res.end();
    };
    await pump();
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    } else {
      res.end();
    }
  } finally {
    req.off('close', onClose);
  }
});
