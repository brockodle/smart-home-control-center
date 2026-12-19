/**
 * Done → Coming Soon is conditional: only watched TV with a future
 * episode/season schedule (never movies, never Done with no upcoming date).
 */

export type DoneReopenSchedule = {
  nextDate: string | null;
  kind: 'season' | 'episode' | 'streaming' | 'theatrical' | null;
};

export type DoneReopenItem = {
  watched: boolean;
  type: 'movie' | 'tv';
};

/**
 * True when a Done TV show should be cleared of watched and bucketed into Coming Soon.
 * `comingSoonEligible` is the result of the normal Coming Soon schedule rules (incl. force flags).
 */
export function shouldReopenDoneTvForComingSoon(
  item: DoneReopenItem,
  schedule: DoneReopenSchedule,
  comingSoonEligible: boolean
): boolean {
  if (!item.watched) return false;
  if (item.type !== 'tv') return false;
  if (schedule.kind !== 'episode' && schedule.kind !== 'season') return false;
  return comingSoonEligible;
}
