/**
 * Compare cast media_duration to a library book's runtime.
 * Long audiobooks (LOTR, etc.) are often a few minutes off Libation/Audible
 * length, so the window scales with runtime. Short titles stay tight so
 * same-length unrelated books are not collapsed together.
 */

export function audiobookDurationMatch(
  castSec: number,
  candidateSec: number
): { tight: boolean; close: boolean; deltaSec: number } {
  const deltaSec = Math.abs(castSec - candidateSec);
  const span = Math.max(castSec, candidateSec);
  if (span >= 3 * 3600) {
    const tight = Math.max(5 * 60, span * 0.012);
    const close = Math.max(8 * 60, span * 0.02);
    return { tight: deltaSec <= tight, close: deltaSec <= close, deltaSec };
  }
  return {
    tight: deltaSec <= 90,
    close: deltaSec <= 240,
    deltaSec,
  };
}

/** Ignore Chromecast device names stuffed into media_artist / album. */
export function usableAudiobookArtist(
  artist?: string | null,
  deviceName?: string | null
): string {
  const a = String(artist || '').trim();
  if (!a) return '';
  const d = String(deviceName || '').trim();
  if (!d) return a;
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return norm(a) === norm(d) ? '' : a;
}
