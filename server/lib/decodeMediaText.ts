/**
 * Decode HTML entities and common unicode escapes in media titles
 * (YouTube Data API often returns HTML-encoded titles).
 */
export function decodeMediaText(raw: string | null | undefined): string {
  if (raw == null) return '';
  let s = String(raw);

  // \uXXXX escapes that sometimes appear as literal text
  s = s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16))
  );

  // Numeric HTML entities
  s = s.replace(/&#x([0-9a-fA-F]+);/gi, (_, hex: string) => {
    const code = parseInt(hex, 16);
    return Number.isFinite(code) ? String.fromCodePoint(code) : _;
  });
  s = s.replace(/&#(\d+);/g, (_, dec: string) => {
    const code = parseInt(dec, 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : _;
  });

  // Named entities (common in YouTube / RSS titles)
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    rsquo: '\u2019',
    lsquo: '\u2018',
    rdquo: '\u201D',
    ldquo: '\u201C',
    ndash: '\u2013',
    mdash: '\u2014',
    hellip: '\u2026',
    trade: '\u2122',
    copy: '\u00A9',
    reg: '\u00AE',
  };
  s = s.replace(/&([a-zA-Z]+);/g, (full, name: string) => {
    const key = name.toLowerCase();
    return named[key] ?? full;
  });

  return s.trim();
}
