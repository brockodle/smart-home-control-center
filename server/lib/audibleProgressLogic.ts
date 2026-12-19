/**
 * Pure helpers for Audible → ABS reverse progress sync.
 */

/** Official Audible app only — not Audiobookshelf / generic audiobook players. */
export function isOfficialAudibleApp(appName?: string | null, appId?: string | null): boolean {
  const blob = `${appName || ''} ${appId || ''}`.toLowerCase();
  if (!blob.trim()) return false;
  if (blob.includes('audiobookshelf')) return false;
  if (blob.includes('com.audible')) return true;
  // "Audible for Android on Chromecast" etc. — avoid matching "not audible".
  if (/\baudible\b/.test(blob)) return true;
  return false;
}

const CATCH_UP_EPSILON_SEC = 2;

/**
 * Audible advances ABS only when ahead. Local ABS ahead-of-Audible is preserved.
 */
export function shouldCatchAbsUpToAudible(
  audibleTimeSec: number,
  absTimeSec: number | null | undefined,
  epsilonSec = CATCH_UP_EPSILON_SEC
): boolean {
  const audible = Math.max(0, Number(audibleTimeSec) || 0);
  if (audible <= 0) return false;
  const abs = Math.max(0, Number(absTimeSec) || 0);
  return audible > abs + epsilonSec;
}

export function estimatedHaPosition(opts: {
  mediaPosition?: number | null;
  mediaPositionUpdatedAt?: string | null;
  playing?: boolean;
}): number {
  const base = Math.max(0, Number(opts.mediaPosition) || 0);
  if (!opts.playing || !opts.mediaPositionUpdatedAt) return base;
  const updated = Date.parse(opts.mediaPositionUpdatedAt);
  if (!Number.isFinite(updated)) return base;
  return Math.max(0, base + (Date.now() - updated) / 1000);
}

export type AudnexusChapter = {
  /** 1-based chapter index when known. */
  index?: number;
  title?: string;
  /** Chapter start on the book timeline (seconds). */
  startOffsetSec: number;
  lengthSec?: number;
};

/**
 * Convert HA playhead to book timeline seconds.
 * - Non-chapter titles: treat position as book-absolute when duration looks like a full book,
 *   or when no chapter map is needed.
 * - Chapter-like titles: if HA duration is the full book, treat position as
 *   book-absolute (Chromecast Audible). Otherwise require a chapter map.
 */
export function resolveAudibleBookTime(opts: {
  withinTrackSec: number;
  mediaDurationSec?: number | null;
  chapterNumber?: number | null;
  chapters?: AudnexusChapter[] | null;
  /** Known full-book runtime from Audnexus / library (seconds). */
  bookDurationSec?: number | null;
}): number | null {
  const pos = Math.max(0, Number(opts.withinTrackSec) || 0);
  const chapterNum =
    typeof opts.chapterNumber === 'number' && opts.chapterNumber > 0
      ? Math.floor(opts.chapterNumber)
      : null;
  const chapters = opts.chapters || [];
  const mediaDur = Math.max(0, Number(opts.mediaDurationSec) || 0);
  const bookDur = Math.max(0, Number(opts.bookDurationSec) || 0);

  if (chapterNum != null) {
    const fullBookClock =
      bookDur >= 3 * 3600 &&
      mediaDur >= 3 * 3600 &&
      Math.abs(mediaDur - bookDur) <= Math.max(8 * 60, bookDur * 0.05);
    // Chromecast Audible often labels the chapter but reports the full-book
    // playhead (e.g. 4:09:40 / 21:52:22). Do not add a chapter start offset.
    if (fullBookClock) {
      if (pos > bookDur * 1.05) return null;
      return pos;
    }
    if (!chapters.length) return null;
    const byIndex = chapters.find((c) => c.index === chapterNum);
    const byOrder = chapters[chapterNum - 1];
    const ch = byIndex || byOrder;
    if (!ch) return null;
    const chapterLen = Math.max(0, Number(ch.lengthSec) || 0);
    if (chapterLen > 0 && pos > chapterLen * 1.5 && mediaDur > chapterLen * 2) {
      if (bookDur > 0 && pos > bookDur * 1.05) return null;
      return pos;
    }
    return Math.max(0, ch.startOffsetSec + pos);
  }

  // Absolute book position: HA duration matches book runtime, or no duration cue.
  if (bookDur > 0 && mediaDur > 0) {
    // Within-chapter cast often reports short duration vs full book.
    if (mediaDur < bookDur * 0.5 && chapters.length) {
      // Ambiguous without chapter index — refuse.
      return null;
    }
  }
  if (bookDur > 0 && pos > bookDur * 1.05) return null;
  return pos;
}

export function formatExactTimestamp(seconds: number): string {
  const t = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}
