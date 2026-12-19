/**
 * Chapter / book title heuristics for Audible / audiobook casts.
 */

/** Cast chapter titles: "33", "Chapter 12", "9: The Delegation", "Part 2". */
export function parseAudiobookChapter(title?: string | null): number | null {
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
  // "9: The Delegation" / "12. Nightfall" / "3 - Arrival"
  const numbered = s.match(/^(\d{1,4})\s*[:.\-–—]\s+\S/);
  if (numbered) {
    const n = Number(numbered[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

export function isChapterLikeTitle(title?: string | null): boolean {
  return parseAudiobookChapter(title) != null;
}

/** Chapter display name when title is "9: The Delegation" → "The Delegation". */
export function audiobookChapterLabel(title?: string | null): string | null {
  const s = (title || '').trim();
  if (!s) return null;
  const n = parseAudiobookChapter(s);
  if (n == null) return null;
  if (/^\d{1,4}$/.test(s)) return `Chapter ${n}`;
  const labeled = s.match(/^(?:chapter|ch\.?|part|episode|ep\.?)\s*\d{1,4}\b\s*[:.\-–—]?\s*(.*)$/i);
  if (labeled?.[1]?.trim()) return labeled[1].trim();
  const numbered = s.match(/^\d{1,4}\s*[:.\-–—]\s+(.+)$/);
  if (numbered?.[1]?.trim()) return numbered[1].trim();
  return `Chapter ${n}`;
}

/** Seed Identify search with the chapter name, not "Chapter 4: …". */
export function audiobookSearchSeed(title?: string | null): string {
  const s = (title || '').trim();
  if (!s) return '';
  const label = audiobookChapterLabel(s);
  if (label && !/^chapter\s+\d+$/i.test(label)) return label;
  return s;
}
