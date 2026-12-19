/** Pacific Time (PST/PDT) calendar helpers. Zone id is IANA only — not for UI copy. */
export const PACIFIC_TZ = 'America/Los_Angeles';

/** Current calendar day in Pacific Time as YYYY-MM-DD. */
export function calendarDatePacific(d: Date = new Date()): string {
  return d.toLocaleDateString('en-CA', { timeZone: PACIFIC_TZ });
}

/** True when an ISO date (YYYY-MM-DD or full ISO) falls on Pacific calendar today. */
export function isIsoDateTodayPacific(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const day = String(iso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  return day === calendarDatePacific();
}

/** Ms until next Pacific midnight (for client/server refresh scheduling). */
export function msUntilNextPacificMidnight(now: Date = new Date()): number {
  const today = calendarDatePacific(now);
  const [y, m, d] = today.split('-').map(Number);
  // Probe hours until the Pacific calendar date flips.
  for (let hours = 1; hours <= 48; hours++) {
    const probe = new Date(now.getTime() + hours * 60 * 60 * 1000);
    if (calendarDatePacific(probe) !== today) {
      // Binary refine within this hour.
      let lo = (hours - 1) * 60 * 60 * 1000;
      let hi = hours * 60 * 60 * 1000;
      while (hi - lo > 250) {
        const mid = Math.floor((lo + hi) / 2);
        const midDate = new Date(now.getTime() + mid);
        if (calendarDatePacific(midDate) === today) lo = mid;
        else hi = mid;
      }
      return Math.max(1000, hi);
    }
  }
  // Fallback: ~24h (should not hit).
  void y;
  void m;
  void d;
  return 24 * 60 * 60 * 1000;
}
