/**
 * Build LAN-reachable Jellyfin audio URLs for Home Assistant play_media / Cast.
 * Devices cannot send Authorization headers — ApiKey must be in the query string
 * (Jellyfin 10.11+ / 12.x rejected lowercase api_key).
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';

export function jellyfinAudioStreamUrl(
  itemId: string,
  opts?: { playSessionId?: string }
): string {
  const base = config.jellyfin.url.replace(/\/$/, '');
  const params = new URLSearchParams({
    UserId: config.jellyfin.userId,
    DeviceId: 'rpi-control-center-cast',
    ApiKey: config.jellyfin.apiKey,
    PlaySessionId: opts?.playSessionId || randomUUID(),
    // Prefer direct play; fall back to mp3 HTTP transcode for Cast-hostile codecs.
    Container: 'opus,mp3,aac,m4a,flac,webma,webm,wav,ogg,oga,wma,asf',
    TranscodingContainer: 'mp3',
    TranscodingProtocol: 'http',
    AudioCodec: 'mp3',
    MaxStreamingBitrate: '140000000',
  });
  return `${base}/Audio/${encodeURIComponent(itemId)}/universal?${params}`;
}

export function jellyfinItemImageUrl(itemId: string, maxHeight = 400): string {
  const base = config.jellyfin.url.replace(/\/$/, '');
  const params = new URLSearchParams({
    maxHeight: String(maxHeight),
    quality: '85',
    ApiKey: config.jellyfin.apiKey,
  });
  return `${base}/Items/${encodeURIComponent(itemId)}/Images/Primary?${params}`;
}
