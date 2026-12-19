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
  if (cls === 'speaker') return true;

  const id = entityId.toLowerCase();
  const blob = `${id} ${nameHint}`.toLowerCase();
  if (DISPLAY_EXCLUDE_RE.test(blob) || CAST_JUNK_RE.test(blob)) return false;
  return SPEAKER_ID_RE.test(id) || SPEAKER_BLOB_RE.test(blob);
}

export function isTvMediaPlayer(
  entityId: string,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  if (!entityId.startsWith('media_player.')) return false;
  const cls = (deviceClass || '').toLowerCase().trim();
  if (cls === 'tv') return true;
  const blob = `${entityId} ${nameHint}`.toLowerCase();
  return /android.?tv|google.?tv|googletv|androidtv|shield|power.?crystal|rivendell/.test(blob);
}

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
 * Allowlist is pin/prefer only — not a visibility gate.
 * Cast junk stays hidden unless explicitly allowlisted.
 * Synthetic Jellyfin / Home Cinema sessions are always eligible for NP.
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
  return categorizeMediaPlayer(entityId, nameHint, deviceClass) !== 'junk';
}

export function mediaPlayerInNowPlayingPool(
  entityId: string,
  allowlist: string[] | null | undefined,
  nameHint = '',
  deviceClass?: string | null
): boolean {
  return mediaPlayerVisibleInControls(entityId, allowlist, nameHint, deviceClass);
}
