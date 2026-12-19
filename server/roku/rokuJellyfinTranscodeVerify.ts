import { config } from '../config.js';
import { jellyfinDeviceLooksPreferred } from '../lib/jellyfinHaEnrichment.js';
import { jellyfinHeaders } from '../lib/jellyfinItems.js';
import { upstreamJson } from '../lib/http.js';
import fs from 'node:fs';
import { CONFIG_PATH } from '../config.js';

const DTS_RE = /\b(dts|truehd|dtshd|dts-hd)\b/i;

type SessionStream = {
  Type?: string;
  Codec?: string;
  DisplayTitle?: string;
};

type SessionItem = {
  Name?: string;
  MediaStreams?: SessionStream[];
};

type JellyfinSession = {
  DeviceName?: string;
  Client?: string;
  NowPlayingItem?: SessionItem;
  PlayState?: { PlayMethod?: string };
  TranscodingInfo?: {
    IsAudioDirect?: boolean;
    AudioCodec?: string;
  };
};

function preferredDeviceName(): string {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as {
      jellyfin?: { preferredDeviceName?: string };
    };
    return (raw.jellyfin?.preferredDeviceName || 'Rivendell').trim() || 'Rivendell';
  } catch {
    return 'Rivendell';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function audioLooksDts(session: JellyfinSession): boolean {
  const streams = session.NowPlayingItem?.MediaStreams || [];
  for (const s of streams) {
    if ((s.Type || '').toLowerCase() !== 'audio') continue;
    const blob = `${s.Codec || ''} ${s.DisplayTitle || ''}`;
    if (DTS_RE.test(blob)) return true;
  }
  return false;
}

function audioIsDirectPlay(session: JellyfinSession): boolean {
  const method = (session.PlayState?.PlayMethod || '').toLowerCase();
  if (method === 'directplay') return true;
  if (session.TranscodingInfo?.IsAudioDirect === true) return true;
  if (session.TranscodingInfo?.IsAudioDirect === false) return false;
  // No transcoding info + playing → treat as direct when method unknown and item present.
  return method === '' || method === 'directstream';
}

export const FORCE_TRANSCODE_HINT =
  'Enable Force Transcode (No Remux) in Jellyfin Roku → Settings → Playback. ECP cannot set this per launch.';

/**
 * After a Jellyfin deep-link launch, poll Sessions briefly for Rock U.
 * If audio is still Direct Playing DTS/TrueHD, return a user-facing hint.
 */
export async function verifyJellyfinForceTranscodeAfterLaunch(opts?: {
  attempts?: number;
  delayMs?: number;
}): Promise<string | null> {
  if (!config.jellyfin.apiKey) return null;
  const attempts = opts?.attempts ?? 4;
  const delayMs = opts?.delayMs ?? 2500;
  const preferred = preferredDeviceName();

  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(delayMs);
    const r = await upstreamJson(`${config.jellyfin.url}/Sessions`, {
      headers: jellyfinHeaders(),
    });
    if (!r.ok || !Array.isArray(r.data)) continue;
    const sessions = r.data as JellyfinSession[];
    const rock = sessions.find(
      (s) =>
        (s.NowPlayingItem?.Name || s.NowPlayingItem?.MediaStreams?.length) &&
        (jellyfinDeviceLooksPreferred(s.DeviceName, preferred) ||
          /roku/i.test(s.Client || '') ||
          /roku|streaming stick/i.test(s.DeviceName || ''))
    );
    if (!rock?.NowPlayingItem) continue;
    if (audioLooksDts(rock) && audioIsDirectPlay(rock)) {
      return FORCE_TRANSCODE_HINT;
    }
    // Session found and not a silent DTS case — stop polling.
    if (rock.NowPlayingItem) return null;
  }
  return null;
}
