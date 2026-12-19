/**
 * Nest / Home / Echo speakers for Smart Home Controls + Now Playing.
 * Prefer HA `device_class: speaker` (custom names like Gwent / Fog Cloud).
 * Fall back to id/name patterns. Exclude phones, sticks, browsers.
 */

const SPEAKER_ID_RE =
  /nest_mini|nest_audio|nest_home(?!_hub)|google_home|home_mini|home_max|chromecast_audio|\becho\b|amazon_echo|alexa/;

const SPEAKER_BLOB_RE =
  /\bnest mini\b|\bnest audio\b|\bgoogle home\b|\bhome mini\b|\bhome max\b|\becho\b|\balexa\b|\bamazon echo\b/;

const DISPLAY_EXCLUDE_RE =
  /nest_hub|nest.?hub|smart.?display|smart.?screen|hub.?max|hub.?2nd|lenovo.?smart|\bnebula\b/;

/** Cast junk that must never auto-appear (unless explicitly allowlisted). */
const CAST_JUNK_RE =
  /pixel|iphone|ipad|android.?phone|firefox|chrome|desktop|laptop|macbook|streaming.?stick|chromecast\d|google.?cast$/i;

export type MediaPlayerCategory = 'tv' | 'speaker' | 'smart_display' | 'other' | 'junk';

export function isCastJunkMediaPlayer(entityId: string, nameHint = ''): boolean {
  if (!entityId.startsWith('media_player.')) return false;
  const blob = `${entityId} ${nameHint}`.toLowerCase();
  return CAST_JUNK_RE.test(blob);
}

export function isSmartDisplayMediaPlayer(
  entityId: string,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  if (!entityId.startsWith('media_player.')) return false;
  const cls = (deviceClass || '').toLowerCase().trim();
  if (cls === 'tv' || cls === 'speaker') return false;
  const blob = `${entityId} ${nameHint}`.toLowerCase();
  return DISPLAY_EXCLUDE_RE.test(blob);
}

export function isSpeakerMediaPlayer(
  entityId: string,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  if (!entityId.startsWith('media_player.')) return false;
  const cls = (deviceClass || '').toLowerCase().trim();
  // HA Cast marks Nest/Home speakers (and speaker groups) this way.
  if (cls === 'speaker') return true;

  const id = entityId.toLowerCase();
  const blob = `${id} ${nameHint}`.toLowerCase();
  if (DISPLAY_EXCLUDE_RE.test(blob) || CAST_JUNK_RE.test(blob)) return false;
  return SPEAKER_ID_RE.test(id) || SPEAKER_BLOB_RE.test(blob);
}

/** Google TV / Android TV style players (HA device_class). */
export function isTvMediaPlayer(
  entityId: string,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  if (!entityId.startsWith('media_player.')) return false;
  const cls = (deviceClass || '').toLowerCase().trim();
  if (cls === 'tv') return true;
  const blob = `${entityId} ${nameHint}`.toLowerCase();
  return /android.?tv|google.?tv|googletv|androidtv|shield|power.?crystal|rivendell|rock.?u|\broku\b/.test(
    blob
  );
}

/** Categorize a media_player for Controls grouping + NP tier ranks. */
export function categorizeMediaPlayer(
  entityId: string,
  nameHint = '',
  deviceClass?: string | null
): MediaPlayerCategory {
  if (entityId.startsWith('home_cinema:')) return 'tv';
  if (entityId.startsWith('jellyfin:')) return 'other';
  if (!entityId.startsWith('media_player.')) return 'junk';
  if (isCastJunkMediaPlayer(entityId, nameHint)) return 'junk';
  if (isTvMediaPlayer(entityId, nameHint, deviceClass)) return 'tv';
  if (isSmartDisplayMediaPlayer(entityId, nameHint, deviceClass)) return 'smart_display';
  if (isSpeakerMediaPlayer(entityId, nameHint, deviceClass)) return 'speaker';
  return 'other';
}

/** Category rank for Now Playing auto-pick (lower = preferred). */
export function mediaPlayerCategoryTier(category: MediaPlayerCategory): number {
  switch (category) {
    case 'tv':
      return 0;
    case 'smart_display':
      return 1;
    case 'speaker':
      return 2;
    case 'other':
      return 3;
    default:
      return 9;
  }
}

/**
 * Visible on Smart Home Controls / NP pool.
 * Allowlist is pin/prefer only — not a visibility gate.
 * Cast junk stays hidden unless explicitly allowlisted.
 */
export function mediaPlayerVisibleInControls(
  entityId: string,
  allowlist: string[] | null | undefined,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  if (entityId.startsWith('jellyfin:') || entityId.startsWith('home_cinema:')) return true;
  if (!entityId.startsWith('media_player.')) return false;
  if (allowlist?.length && allowlist.includes(entityId)) return true;
  const cat = categorizeMediaPlayer(entityId, nameHint, deviceClass);
  return cat !== 'junk';
}

/**
 * Eligible for Now Playing auto-pick / pin pool (same membership as Controls media).
 */
export function mediaPlayerInNowPlayingPool(
  entityId: string,
  allowlist: string[] | null | undefined,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  return mediaPlayerVisibleInControls(entityId, allowlist, nameHint, deviceClass);
}

function mediaStateRank(state: string): number {
  if (state === 'playing') return 4;
  if (state === 'paused') return 3;
  if (state === 'on') return 2;
  if (state === 'idle' || state === 'standby') return 1;
  return 0;
}

/** Prefer bare entity ids over HA's `_2` / `_3` cast duplicates when tied. */
function duplicateSuffixPenalty(entityId: string): number {
  const m = entityId.match(/_(\d+)$/);
  if (!m) return 0;
  return Number(m[1]) || 0;
}

export type ControlsMediaPlayer = {
  entity_id: string;
  name: string;
  state: string;
};

/**
 * Collapse HA duplicates (Game Room TV + Rivendell, Power Crystal + _2, …)
 * into one Controls card per logical device.
 */
export function dedupeMediaPlayersForControls<T extends ControlsMediaPlayer>(
  entities: T[],
  opts: {
    preferredId?: string | null;
    allowlist?: string[] | null;
    labelFor: (entity: T) => string;
  }
): T[] {
  if (entities.length <= 1) return entities;

  const allowIndex = new Map<string, number>();
  (opts.allowlist || []).forEach((id, i) => allowIndex.set(id, i));

  const groups = new Map<string, T[]>();
  for (const e of entities) {
    const key = opts.labelFor(e).trim().toLowerCase() || e.entity_id;
    const list = groups.get(key) || [];
    list.push(e);
    groups.set(key, list);
  }

  const picked: T[] = [];
  for (const list of groups.values()) {
    list.sort((a, b) => {
      if (opts.preferredId) {
        if (a.entity_id === opts.preferredId) return -1;
        if (b.entity_id === opts.preferredId) return 1;
      }
      const stateDiff = mediaStateRank(b.state) - mediaStateRank(a.state);
      if (stateDiff !== 0) return stateDiff;
      const ai = allowIndex.has(a.entity_id) ? allowIndex.get(a.entity_id)! : 999;
      const bi = allowIndex.has(b.entity_id) ? allowIndex.get(b.entity_id)! : 999;
      if (ai !== bi) return ai - bi;
      const suffixDiff = duplicateSuffixPenalty(a.entity_id) - duplicateSuffixPenalty(b.entity_id);
      if (suffixDiff !== 0) return suffixDiff;
      return a.entity_id.localeCompare(b.entity_id);
    });
    picked.push(list[0]);
  }

  picked.sort((a, b) => {
    if (opts.preferredId) {
      if (a.entity_id === opts.preferredId) return -1;
      if (b.entity_id === opts.preferredId) return 1;
    }
    const ai = allowIndex.has(a.entity_id) ? allowIndex.get(a.entity_id)! : 999;
    const bi = allowIndex.has(b.entity_id) ? allowIndex.get(b.entity_id)! : 999;
    if (ai !== bi) return ai - bi;
    return opts.labelFor(a).localeCompare(opts.labelFor(b));
  });

  return picked;
}
