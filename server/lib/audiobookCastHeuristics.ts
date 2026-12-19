/**
 * Detect audiobook playback when HA / Bluetooth speakers only report content_type=music.
 * Audible → JBL Charge / Nest / Cast often omits app_name; book metadata still lands in
 * media_artist + media_album_name + long media_duration.
 */

import { isChapterLikeTitle } from './audiobookChapter.js';
import { usableAudiobookArtist } from './audiobookDuration.js';

export type AudiobookCastSignals = {
  appName?: string | null;
  contentType?: string | null;
  mediaContentId?: string | null;
  source?: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  durationSec?: number | null;
  deviceName?: string | null;
};

function appBlob(opts: AudiobookCastSignals): string {
  return `${opts.appName || ''} ${opts.contentType || ''} ${opts.mediaContentId || ''} ${opts.source || ''}`.toLowerCase();
}

function isAudiobookAppLabel(blob: string): boolean {
  if (!blob.trim()) return false;
  if (blob.includes('audiobook')) return true;
  if (blob.includes('audible')) return true;
  if (blob.includes('audiobookshelf')) return true;
  if (blob.includes('com.audible')) return true;
  return false;
}

/** Speaker / Bluetooth casts with book-shaped metadata (no Audible app label). */
export function looksLikeBluetoothAudiobookCast(opts: AudiobookCastSignals): boolean {
  const ct = (opts.contentType || '').toLowerCase().trim();
  if (ct && ct !== 'music' && ct !== 'audio') return false;

  const artist = usableAudiobookArtist(opts.artist, opts.deviceName);
  if (!artist) return false;

  const title = (opts.title || '').trim();
  const album = (opts.album || '').trim();
  const duration = opts.durationSec;

  // Full book or long chapter on a speaker (e.g. 15h Jurassic Park).
  if (duration != null && duration >= 3600) return true;

  // Book title in album + chapter/different track title on a long cast.
  if (album && title && album !== title) {
    if (isChapterLikeTitle(title)) return true;
    if (duration != null && duration >= 20 * 60) return true;
  }

  // Chapter-shaped title with a credited author.
  if (title && isChapterLikeTitle(title)) return true;

  // Medium-length spoken chapter (typical Audible chapter on BT).
  if (duration != null && duration >= 20 * 60 && album) return true;

  return false;
}

/** App label, content id, or speaker-cast book metadata. */
export function looksLikeAudiobookCast(opts: AudiobookCastSignals): boolean {
  if (isAudiobookAppLabel(appBlob(opts))) return true;
  return looksLikeBluetoothAudiobookCast(opts);
}
