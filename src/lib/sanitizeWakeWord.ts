/**
 * Strip an accidental leading assistant wake phrase only.
 * Does not remove "Alexa" / "Google" mid-sentence.
 */
export function sanitizeWakeWord(transcript: string): string {
  const text = String(transcript ?? '').trim();
  if (!text) return '';

  const stripped = text.replace(
    /^(?:hey\s+alexa|alexa|okay\s+google|ok\s+google|hey\s+google|google)\b[,:\s-]*/i,
    ''
  );
  return stripped.trim();
}
