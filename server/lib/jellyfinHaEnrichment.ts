import fs from 'node:fs';
import { CONFIG_PATH, config } from '../config.js';
import { upstreamJson } from './http.js';
import { jellyfinHeaders } from './jellyfinItems.js';
import { haEntitiesForRokuDevice, readServicesRoku } from '../roku/rokuDeviceRegistry.js';

type JellyfinNowPlayingItem = {
  Id?: string;
  Name?: string;
  SeriesName?: string;
  Type?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  RunTimeTicks?: number;
};

type JellyfinSession = {
  Id?: string;
  DeviceName?: string;
  Client?: string;
  NowPlayingItem?: JellyfinNowPlayingItem;
  PlayState?: {
    IsPaused?: boolean;
    PositionTicks?: number;
  };
};

export type JellyfinEnrichableEntity = {
  entity_id: string;
  state: string;
  name?: string;
  attributes?: {
    app_name?: unknown;
    app_id?: unknown;
    media_title?: unknown;
    media_series_title?: unknown;
    media_season?: unknown;
    media_episode?: unknown;
    media_content_id?: unknown;
    media_content_type?: unknown;
    media_position?: unknown;
    media_duration?: unknown;
    media_position_updated_at?: unknown;
    [key: string]: unknown;
  };
};

type ServicesFile = {
  jellyfin?: { preferredDeviceName?: string };
  homeAssistant?: { castTargetEntityId?: string };
};

function attrText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function readPreferredDeviceName(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
    return (raw.jellyfin?.preferredDeviceName || 'Rivendell').trim() || 'Rivendell';
  } catch {
    return 'Rivendell';
  }
}

function readCastTargetEntityId(): string | null {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as ServicesFile;
    return raw.homeAssistant?.castTargetEntityId || null;
  } catch {
    return null;
  }
}

export function jellyfinDeviceLooksPreferred(
  deviceName: string | null | undefined,
  preferredDeviceName?: string | null
): boolean {
  const name = (deviceName || '').trim();
  if (!name) return false;
  const needle = (preferredDeviceName || 'Rivendell').toLowerCase();
  const lower = name.toLowerCase();
  return lower.includes(needle) || /rock.?u|rivendell|game.?room/i.test(name);
}

function isEpisode(item: JellyfinNowPlayingItem): boolean {
  const typeName = (item.Type || '').toLowerCase();
  return typeName === 'episode' || Boolean(item.SeriesName && typeName !== 'movie');
}

function rockUEntityIds(): Set<string> {
  const ids = new Set<string>();
  const cast = readCastTargetEntityId();
  if (cast) ids.add(cast);
  for (const d of readServicesRoku().devices) {
    if (!d.enabled) continue;
    for (const id of haEntitiesForRokuDevice(d.id)) ids.add(id);
  }
  ids.add('media_player.game_room_rock_u');
  return ids;
}

function sessionMatchesEntity(
  session: JellyfinSession,
  entity: JellyfinEnrichableEntity,
  preferredName: string
): boolean {
  const device = (session.DeviceName || '').trim();
  if (!device) return false;
  if (rockUEntityIds().has(entity.entity_id)) {
    return jellyfinDeviceLooksPreferred(device, preferredName);
  }
  const entityLabel = `${entity.name || ''} ${entity.entity_id}`.toLowerCase();
  const d = device.toLowerCase();
  if (entityLabel.includes(d) || d.includes((entity.name || '').toLowerCase().trim())) {
    return Boolean(entity.name && entity.name.trim());
  }
  if (/rock.?u/i.test(device) && /rock.?u|roku/i.test(entityLabel)) return true;
  return false;
}

function mergeSessionIntoEntity(entity: JellyfinEnrichableEntity, session: JellyfinSession): void {
  const item = session.NowPlayingItem;
  if (!item?.Id && !item?.Name) return;
  const episode = isEpisode(item);
  const playState = session.PlayState;
  const hasPlayState = playState != null;
  const paused = Boolean(playState?.IsPaused);
  const positionTicks = playState?.PositionTicks;
  const durationTicks =
    typeof item.RunTimeTicks === 'number' && Number.isFinite(item.RunTimeTicks)
      ? item.RunTimeTicks
      : null;
  if (!entity.attributes) entity.attributes = {};
  if (hasPlayState) entity.state = paused ? 'paused' : 'playing';
  entity.attributes.media_title = episode
    ? item.SeriesName || item.Name || entity.attributes.media_title
    : item.Name || entity.attributes.media_title;
  entity.attributes.media_series_title =
    item.SeriesName || entity.attributes.media_series_title;
  entity.attributes.media_season =
    item.ParentIndexNumber ?? entity.attributes.media_season;
  entity.attributes.media_episode = item.IndexNumber ?? entity.attributes.media_episode;
  entity.attributes.media_content_id = item.Id || entity.attributes.media_content_id;
  entity.attributes.media_content_type = episode
    ? 'tvshow'
    : (item.Type || '').toLowerCase() === 'movie'
      ? 'movie'
      : entity.attributes.media_content_type;
  if (typeof positionTicks === 'number' && Number.isFinite(positionTicks)) {
    const positionSec = positionTicks / 10_000_000;
    const prevPos = Number(entity.attributes.media_position);
    const prevAt = entity.attributes.media_position_updated_at;
    const unchanged =
      Number.isFinite(prevPos) && Math.abs(prevPos - positionSec) <= 0.75;
    entity.attributes.media_position = positionSec;
    entity.attributes.media_position_updated_at =
      unchanged && typeof prevAt === 'string' && prevAt.trim()
        ? prevAt
        : new Date().toISOString();
  }
  if (durationTicks != null) {
    entity.attributes.media_duration = durationTicks / 10_000_000;
  }
  // JF session wins over ECP app labels.
  entity.attributes.app_name = 'Jellyfin';
  entity.attributes.app_id = 'jellyfin';
}

/**
 * When Jellyfin reports Now Playing on Rock U (or matching HA entity),
 * overlay JF media_* / transport onto HA so NP + Up Next sync see real metadata.
 * Unmatched video sessions are appended as synthetic jellyfin:* entities.
 */
export async function enrichHaEntitiesWithJellyfinSessions(
  entities: JellyfinEnrichableEntity[]
): Promise<void> {
  if (!config.jellyfin.apiKey) return;
  const media = entities.filter((e) => e.entity_id.startsWith('media_player.'));
  if (!media.length && entities.length) {
    /* still allow synthetic inject into empty media lists */
  }

  const r = await upstreamJson(`${config.jellyfin.url}/Sessions`, {
    headers: jellyfinHeaders(),
  });
  if (!r.ok || !Array.isArray(r.data)) return;
  const sessions = (r.data as JellyfinSession[]).filter(
    (s) => s.NowPlayingItem?.Id || s.NowPlayingItem?.Name
  );
  if (!sessions.length) return;

  const preferredName = readPreferredDeviceName();
  const matchedSessionIds = new Set<string>();
  for (const entity of media) {
    const match =
      sessions.find((s) => sessionMatchesEntity(s, entity, preferredName)) ||
      (rockUEntityIds().has(entity.entity_id)
        ? sessions.find((s) => jellyfinDeviceLooksPreferred(s.DeviceName, preferredName))
        : null);
    if (match) {
      mergeSessionIntoEntity(entity, match);
      if (match.Id) matchedSessionIds.add(match.Id);
    }
  }

  // Surface unmatched video sessions so NP / Up Next aren't blind to browser/phone JF.
  const castTarget = readCastTargetEntityId();
  for (const session of sessions) {
    if (session.Id && matchedSessionIds.has(session.Id)) continue;
    if (!jellyfinItemIsVideo(session.NowPlayingItem)) continue;
    const device = (session.DeviceName || '').trim() || 'Jellyfin';
    const room = jellyfinDeviceLooksPreferred(device, preferredName);
    const entityId =
      room && castTarget
        ? castTarget
        : session.Id
          ? `jellyfin:${session.Id}`
          : `jellyfin:${device.toLowerCase().replace(/\s+/g, '_')}`;
    // Prefer overlaying onto cast target when room match wasn't already enriched.
    const existing = entities.find((e) => e.entity_id === entityId);
    if (existing) {
      mergeSessionIntoEntity(existing, session);
      continue;
    }
    const synthetic: JellyfinEnrichableEntity = {
      entity_id: entityId,
      state: 'idle',
      name: device,
      attributes: { friendly_name: device },
    };
    mergeSessionIntoEntity(synthetic, session);
    entities.push(synthetic);
  }
}

function jellyfinItemIsVideo(item: JellyfinNowPlayingItem | null | undefined): boolean {
  if (!item) return false;
  if (!item.Id && !item.Name) return false;
  const typeName = (item.Type || '').toLowerCase();
  if (
    typeName === 'audio' ||
    typeName === 'audiobook' ||
    typeName === 'musicalbum' ||
    typeName === 'musicartist' ||
    typeName === 'musicvideo' ||
    typeName === 'playlist'
  ) {
    return false;
  }
  if (
    typeName === 'movie' ||
    typeName === 'episode' ||
    typeName === 'video' ||
    typeName === 'trailer' ||
    typeName === 'recording'
  ) {
    return true;
  }
  if (item.SeriesName) return true;
  return Boolean(item.Name || item.Id);
}

const PLACEHOLDER_TITLE_RE =
  /^(netflix|hulu|disney(\+| plus)?|max|prime( video)?|youtube( (tv|music))?|jellyfin|roku|native ui)$/i;

/** App-name / channel-name titles are not searchable media titles (Roku ECP). */
export function isPlaceholderCastTitle(
  title?: string | null,
  appName?: string | null
): boolean {
  const t = (title || '').trim();
  if (!t) return true;
  if (PLACEHOLDER_TITLE_RE.test(t)) return true;
  const app = (appName || '').trim();
  if (app && t.toLowerCase() === app.toLowerCase()) return true;
  return false;
}

/** True when media_title is empty or equals the app/plugin label (not a real title). */
export function isWeakCastTitle(attrs?: {
  media_title?: unknown;
  app_name?: unknown;
  source?: unknown;
} | null): boolean {
  return isPlaceholderCastTitle(
    attrText(attrs?.media_title),
    attrText(attrs?.app_name) || attrText(attrs?.source)
  );
}
