/**
 * Audiobook title similarity: token F1 plus containment so a series label
 * ("Ghost Hunters Adventure Club") still matches a full Audible title
 * ("… AND THE EXPRESS TRAIN TO NOWHERE").
 */

const STOP = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'to',
  'in',
  'for',
  'on',
  'with',
  'by',
  'unabridged',
  'abridged',
  'audiobook',
  'book',
]);

export function normalizeAudiobookTitle(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[''`]/g, '')
    .replace(/\s*\((?:unabridged|abridged)\)\s*$/i, '')
    .replace(/[:;|–—]/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function significantAudiobookTokens(s: string): string[] {
  return normalizeAudiobookTitle(s)
    .split(' ')
    .filter((t) => t && !STOP.has(t) && t.length > 1);
}

function tokenSetOverlap(a: string[], b: string[]): { overlap: number; recall: number; precision: number } {
  if (!a.length || !b.length) return { overlap: 0, recall: 0, precision: 0 };
  const bSet = new Set(b);
  let overlap = 0;
  for (const t of new Set(a)) {
    if (bSet.has(t)) overlap += 1;
  }
  return {
    overlap,
    recall: overlap / new Set(a).size,
    precision: overlap / new Set(b).size,
  };
}

/** 0–100. Containment of the shorter significant-token set scores high. */
export function audiobookTitleSimilarity(query: string, candidate: string): number {
  const qn = normalizeAudiobookTitle(query);
  const cn = normalizeAudiobookTitle(candidate);
  if (!qn || !cn) return 0;
  if (qn === cn) return 100;
  if (qn.startsWith(cn) || cn.startsWith(qn)) {
    const shorter = qn.length <= cn.length ? qn : cn;
    const longer = qn.length > cn.length ? qn : cn;
    if (shorter.length >= 12) {
      return Math.max(88, Math.round(100 * (shorter.length / longer.length)));
    }
  }

  const qTokens = significantAudiobookTokens(query);
  const cTokens = significantAudiobookTokens(candidate);
  if (!qTokens.length || !cTokens.length) return 0;

  const { overlap, recall, precision } = tokenSetOverlap(qTokens, cTokens);
  if (overlap === 0) return 0;
  const f1 = (2 * recall * precision) / (recall + precision);
  let score = Math.round(f1 * 100);

  const shorter = qTokens.length <= cTokens.length ? qTokens : cTokens;
  const longer = qTokens.length > cTokens.length ? qTokens : cTokens;
  if (shorter.length >= 2) {
    const contained = tokenSetOverlap(shorter, longer);
    if (contained.recall >= 0.99) {
      const ratio = shorter.length / longer.length;
      score = Math.max(score, Math.round(70 + 30 * ratio));
    } else if (contained.recall >= 0.8 && shorter.length >= 3) {
      score = Math.max(score, Math.round(62 + 20 * contained.recall));
    }
  }

  return Math.max(0, Math.min(100, score));
}

/** Best similarity of query against title / subtitle / series. */
export function audiobookFieldSimilarity(
  query: string,
  fields: Array<string | null | undefined>
): number {
  const q = (query || '').trim();
  if (!q) return 0;
  let best = 0;
  for (const f of fields) {
    if (!f || !String(f).trim()) continue;
    best = Math.max(best, audiobookTitleSimilarity(q, f));
  }
  return best;
}
