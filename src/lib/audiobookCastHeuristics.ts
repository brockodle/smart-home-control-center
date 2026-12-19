/**
 * Client mirror of server/lib/audiobookCastHeuristics.ts — keep in sync.
 * Detect audiobook playback when Bluetooth / network speakers report content_type=music.
 */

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
  enrichType?: string | null;
};

function normalizeName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function usableArtist(artist?: string | null, deviceName?: string | null): string {
  const a = String(artist || '').trim();
  if (!a) return '';
  const d = String(deviceName || '').trim();
  if (!d) return a;
  return normalizeName(a) === normalizeName(d) ? '' : a;
}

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

function parseAudiobookChapter(title?: string | null): number | null {
  const s = (title || '').trim();
  if (!s) return null;
  if (/^\d{1,4}$/.test(s)) {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const labeled = s.match(/^(?:chapter|ch\.?|part|episode|ep\.?)\s*(\d{1,4})\b/i);
  if (labeled) {
    const n = Number(labeled[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const numbered = s.match(/^(\d{1,4})\s*[:.\-–—]\s+\S/);
  if (numbered) {
    const n = Number(numbered[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function isChapterTitle(title?: string | null): boolean {
  return parseAudiobookChapter(title) != null;
}

export function looksLikeBluetoothAudiobookCast(opts: AudiobookCastSignals): boolean {
  const ct = (opts.contentType || '').toLowerCase().trim();
  if (ct && ct !== 'music' && ct !== 'audio') return false;

  const artist = usableArtist(opts.artist, opts.deviceName);
  if (!artist) return false;

  const title = (opts.title || '').trim();
  const album = (opts.album || '').trim();
  const duration = opts.durationSec;

  if (duration != null && duration >= 3600) return true;
  if (album && title && album !== title) {
    if (isChapterTitle(title)) return true;
    if (duration != null && duration >= 20 * 60) return true;
  }
  if (title && isChapterTitle(title)) return true;
  if (duration != null && duration >= 20 * 60 && album) return true;
  return false;
}

export function looksLikeAudiobookCast(opts: AudiobookCastSignals): boolean {
  if (opts.enrichType === 'audiobook') return true;
  if (isAudiobookAppLabel(appBlob(opts))) return true;
  return looksLikeBluetoothAudiobookCast(opts);
}
