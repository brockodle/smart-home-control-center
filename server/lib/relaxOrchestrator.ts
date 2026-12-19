import { config } from '../config.js';
import { haHeaders } from './haAuth.js';
import { upstreamJson } from './http.js';
import {
  areaIdsForScope,
  listAreas,
  listFloors,
  resolveScopeTargets,
} from './haRegistry.js';
import { getRelaxPreset, pickSearchQuery } from './relaxPresets.js';
import { searchYoutubeVideos, type YoutubeVideoDto } from './youtubeClient.js';
import {
  absStreamUrl,
  resolveTrackForPosition,
  startAbsPlaySession,
} from './audiobookshelfClient.js';
import { readServicesAndroidTv } from '../android-tv/androidTvDeviceRegistry.js';
import { readServicesRoku } from '../roku/rokuDeviceRegistry.js';
import { createAndroidTvAdbService } from '../android-tv/androidTvAdbService.js';
import { createProcessRunner } from '../android-tv/processRunner.js';
import { createRokuEcpClient } from '../roku/rokuEcpClient.js';
import { getProvider } from '../android-tv/androidTvProviderRegistry.js';
import { createRelaxSyncSession } from './relaxSyncSession.js';

const MAX_TARGETS = 6;

export async function getRelaxScope() {
  const [areas, floors] = await Promise.all([listAreas(), listFloors()]);
  const areaRows = await Promise.all(
    areas.map(async (a) => {
      const targets = await resolveScopeTargets([a.area_id]);
      return {
        id: a.area_id,
        name: a.name,
        mediaPlayerCount: targets.mediaPlayers.length,
        lightCount: targets.lights.length,
      };
    })
  );
  return { areas: areaRows, floors };
}

const RELAX_YT_RESULT_LIMIT = 8;

const NATURE_AMBIENCE_BUCKETS = [
  { id: 'rain', query: 'rain on window ambience 10 hours black screen' },
  { id: 'beach', query: 'ocean waves beach ambiance 4 hours relaxing' },
  { id: 'forest', query: 'forest birds stream nature sounds long' },
] as const;

async function searchNatureAmbienceVideos(): Promise<YoutubeVideoDto[]> {
  const buckets = await Promise.all(
    NATURE_AMBIENCE_BUCKETS.map(async (bucket) => ({
      bucket: bucket.id,
      results: await searchYoutubeVideos(bucket.query, 3),
    }))
  );

  const picked: YoutubeVideoDto[] = [];
  const seen = new Set<string>();

  for (const { results } of buckets) {
    const first = results.find((hit) => !seen.has(hit.id));
    if (!first) continue;
    picked.push(first);
    seen.add(first.id);
  }

  for (const { results } of buckets) {
    for (const hit of results) {
      if (picked.length >= RELAX_YT_RESULT_LIMIT) break;
      if (seen.has(hit.id)) continue;
      picked.push(hit);
      seen.add(hit.id);
    }
    if (picked.length >= RELAX_YT_RESULT_LIMIT) break;
  }

  return picked;
}

export async function searchRelaxYoutube(query: string) {
  const q = query.trim();
  if (!q) return { query: q, results: [] as YoutubeVideoDto[] };
  const results = await searchYoutubeVideos(q, RELAX_YT_RESULT_LIMIT);
  return { query: q, results };
}

export async function searchRelaxPreset(activity: string, seed?: number) {
  const preset = getRelaxPreset(activity);
  if (!preset) return { error: 'Unknown activity', results: [] };

  if (activity === 'nature') {
    const results = await searchNatureAmbienceVideos();
    return { preset, query: 'rain · beach · forest', results };
  }

  const query = pickSearchQuery(preset, seed);
  if (!query) return { preset, query: null, results: [] };
  const results = await searchYoutubeVideos(query, RELAX_YT_RESULT_LIMIT);
  return { preset, query, results };
}

function entityToAndroidTvDevice(entityId: string) {
  const { devices } = readServicesAndroidTv();
  for (const d of devices) {
    const ids = [
      `media_player.${d.id.replace(/-/g, '_')}`,
      ...(d.id.includes('game-room')
        ? [
            'media_player.game_room_rivendell',
            'media_player.game_room_tv',
            'media_player.game_room_tv_2',
            'media_player.game_room_tv_3',
          ]
        : []),
      ...(d.id.includes('power-crystal')
        ? ['media_player.power_crystal', 'media_player.power_crystal_2']
        : []),
    ];
    if (ids.includes(entityId)) return d;
  }
  return null;
}

function entityToRokuDevice(entityId: string) {
  const { devices } = readServicesRoku();
  return (
    devices.find((d) => (d.haEntityIds || []).includes(entityId)) ||
    (entityId === 'media_player.game_room_rock_u'
      ? devices.find((d) => d.id === 'rock-u')
      : null)
  );
}

async function haState(entityId: string) {
  const r = await upstreamJson(`${config.ha.url}/api/states/${encodeURIComponent(entityId)}`, {
    headers: haHeaders(),
  });
  return (r.data || null) as { state?: string; attributes?: Record<string, unknown> } | null;
}

async function playYoutubeOnHa(entityId: string, videoId: string, title: string) {
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  await upstreamJson(`${config.ha.url}/api/services/media_player/play_media`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({
      entity_id: entityId,
      media_content_id: url,
      media_content_type: 'url',
      extra: { metadata: { title } },
    }),
  });
}

async function playYoutubeOnAndroidTv(entityId: string, videoId: string) {
  const device = entityToAndroidTvDevice(entityId);
  if (!device) throw new Error(`No Android TV mapped to ${entityId}`);
  const yt = getProvider('youtube');
  const url = `https://www.youtube.com/watch?v=${videoId}`;
  const adb = createAndroidTvAdbService(createProcessRunner());
  const r = await adb.startView(device, url, yt?.packageName);
  if (!r.ok) throw new Error(`ADB YouTube launch failed on ${device.name}`);
}

async function playYoutubeOnRoku(entityId: string, videoId: string) {
  const device = entityToRokuDevice(entityId);
  if (!device) throw new Error(`No Roku mapped to ${entityId}`);
  const ecp = createRokuEcpClient();
  await ecp.launch(device, '837', { contentId: videoId });
}

async function playAbsOnHa(entityId: string, itemId: string) {
  const sessionRes = await startAbsPlaySession(itemId);
  if (!sessionRes.ok || !sessionRes.session) {
    throw new Error(sessionRes.error || 'ABS session failed');
  }
  const session = sessionRes.session;
  const tracks = session.audioTracks || [];
  const currentTime = Number(session.currentTime ?? session.startTime ?? 0) || 0;
  const resolved = resolveTrackForPosition(tracks, currentTime);
  if (!resolved?.track?.contentUrl) throw new Error('No ABS track');
  const streamUrl = absStreamUrl(resolved.track.contentUrl);
  const title = session.displayTitle || 'Audiobook';
  await upstreamJson(`${config.ha.url}/api/services/media_player/play_media`, {
    method: 'POST',
    headers: haHeaders(),
    body: JSON.stringify({
      entity_id: entityId,
      media_content_id: streamUrl,
      media_content_type: 'music',
      extra: { metadata: { title, artist: session.displayAuthor || '' } },
    }),
  });
}

export async function startRelaxSession(input: {
  areaIds?: string[];
  floorIds?: string[];
  activity: string;
  youtubeVideoId?: string | null;
  absItemId?: string | null;
  mediaTitle?: string | null;
}) {
  if (!config.ha.token) throw new Error('Set HA_TOKEN in .env');

  const areaIds = await areaIdsForScope({
    areaIds: input.areaIds,
    floorIds: input.floorIds,
  });
  if (!areaIds.length) throw new Error('Select at least one room or floor');

  const scope = await resolveScopeTargets(areaIds);
  const players = scope.mediaPlayers.slice(0, MAX_TARGETS);
  if (!players.length) throw new Error('No media players in the selected scope');

  const preset = getRelaxPreset(input.activity);
  if (!preset) throw new Error('Unknown relax activity');

  const results: Array<{ entityId: string; ok: boolean; error?: string }> = [];

  if (preset.id === 'audiobook') {
    const itemId = input.absItemId?.trim();
    if (!itemId) throw new Error('Select an audiobook');
    await Promise.allSettled(
      players.map(async (entityId) => {
        try {
          await playAbsOnHa(entityId, itemId);
          results.push({ entityId, ok: true });
        } catch (err) {
          results.push({
            entityId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
    );
  } else {
    const videoId = input.youtubeVideoId?.trim();
    if (!videoId) throw new Error('Select a video');
    const title = input.mediaTitle || 'Relax';
    await Promise.allSettled(
      players.map(async (entityId) => {
        try {
          const st = await haState(entityId);
          const deviceClass = String(st?.attributes?.device_class || '').toLowerCase();
          const android = entityToAndroidTvDevice(entityId);
          const roku = entityToRokuDevice(entityId);
          if (android && deviceClass === 'tv') {
            await playYoutubeOnAndroidTv(entityId, videoId);
          } else if (roku) {
            await playYoutubeOnRoku(entityId, videoId);
          } else {
            await playYoutubeOnHa(entityId, videoId, title);
          }
          results.push({ entityId, ok: true });
        } catch (err) {
          results.push({
            entityId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
    );
  }

  const okTargets = results.filter((r) => r.ok).map((r) => r.entityId);
  if (!okTargets.length) {
    throw new Error(results[0]?.error || 'Failed to start on any device');
  }

  const session = createRelaxSyncSession({
    activity: input.activity,
    areaIds,
    targets: okTargets,
    contentRef:
      preset.id === 'audiobook'
        ? { kind: 'audiobook' as const, itemId: input.absItemId || '' }
        : {
            kind: 'youtube' as const,
            videoId: input.youtubeVideoId || '',
            title: input.mediaTitle || '',
          },
    areaLabels: scope.areas.map((a) => a.name),
  });

  try {
    const { startRelaxAmbientCycle } = await import('./ambientLighting.js');
    void startRelaxAmbientCycle(areaIds).catch(() => undefined);
  } catch {
    /* ignore */
  }

  return { session, results, scope };
}
