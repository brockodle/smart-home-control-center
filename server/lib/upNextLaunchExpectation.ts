import fs from 'node:fs';
import { DATA_DIR } from '../config.js';
import { haEntitiesForRokuDevice, readServicesRoku } from '../roku/rokuDeviceRegistry.js';

const PATH = `${DATA_DIR}/up-next-launch-expectation.json`;

/** How long after an Up Next TV launch we offer “is this that show?” */
export const LAUNCH_EXPECTATION_TTL_MS = 12 * 60 * 1000;

/** Auto-bind launch identity without a Yes tap (still requires matching device + title). */
export const LAUNCH_EXPECTATION_AUTO_APPLY_MS = 5 * 60 * 1000;

export type UpNextLaunchExpectation = {
  at: string;
  expiresAt: string;
  deviceId: string;
  deviceName?: string;
  /** HA media_player entity ids that count as this TV. */
  haEntityIds: string[];
  provider: string;
  mediaId: string;
  mediaType: 'movie' | 'tv' | 'episode';
  title: string;
  tmdbId?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
};

export function launchExpectationAgeMs(
  expectation: UpNextLaunchExpectation,
  now = Date.now()
): number {
  const at = Date.parse(expectation.at);
  if (!Number.isFinite(at)) return Number.POSITIVE_INFINITY;
  return now - at;
}

export function isWithinLaunchAutoApplyWindow(
  expectation: UpNextLaunchExpectation,
  now = Date.now()
): boolean {
  const age = launchExpectationAgeMs(expectation, now);
  return age >= 0 && age < LAUNCH_EXPECTATION_AUTO_APPLY_MS;
}

function empty(): null {
  return null;
}

export function loadLaunchExpectation(): UpNextLaunchExpectation | null {
  try {
    if (!fs.existsSync(PATH)) return empty();
    const raw = JSON.parse(fs.readFileSync(PATH, 'utf8')) as UpNextLaunchExpectation;
    if (!raw?.at || !raw?.deviceId || !raw?.title) return empty();
    if (Date.parse(raw.expiresAt) <= Date.now()) {
      clearLaunchExpectation();
      return empty();
    }
    return raw;
  } catch {
    return empty();
  }
}

export function clearLaunchExpectation(): void {
  try {
    if (fs.existsSync(PATH)) fs.unlinkSync(PATH);
  } catch {
    /* ignore */
  }
}

/** Map TV device id (Android TV or Roku) → likely HA media_player entity ids. */
export function haEntitiesForAndroidTvDevice(deviceId: string): string[] {
  const rokuHit = readServicesRoku().devices.find((d) => d.id === deviceId);
  if (rokuHit) return haEntitiesForRokuDevice(deviceId);
  const id = deviceId.toLowerCase();
  if (id.includes('rock-u') || id.includes('rock_u')) {
    return ['media_player.game_room_rock_u'];
  }
  if (id.includes('game-room') || id.includes('rivendell')) {
    return [
      'media_player.game_room_rivendell',
      'media_player.game_room_tv',
      'media_player.game_room_tv_2',
      'media_player.game_room_tv_3',
    ];
  }
  if (id.includes('power-crystal') || id.includes('power_crystal')) {
    return ['media_player.power_crystal', 'media_player.power_crystal_2'];
  }
  // Best-effort: media_player.<device_id with dashes→underscores>
  return [`media_player.${id.replace(/-/g, '_')}`];
}

/** Soft match cast app name to Android TV provider key. */
export function providerMatchesApp(provider: string, appName: string | null | undefined): boolean {
  const app = (appName || '').toLowerCase();
  if (!app) return true; // unknown app — still offer confirm
  const p = provider.toLowerCase();
  const table: Record<string, RegExp> = {
    prime_video: /prime|amazon/,
    netflix: /netflix/,
    disney_plus: /disney/,
    hulu: /hulu/,
    max: /\bmax\b|hbo/,
    paramount_plus: /paramount/,
    peacock: /peacock/,
    apple_tv: /apple/,
    youtube: /youtube|youtu\.be/,
    jellyfin: /jellyfin/,
  };
  const re = table[p];
  return re ? re.test(app) : true;
}

export function setLaunchExpectation(input: {
  deviceId: string;
  deviceName?: string;
  provider: string;
  mediaId: string;
  mediaType: 'movie' | 'tv' | 'episode';
  title: string;
  tmdbId?: number | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
}): UpNextLaunchExpectation {
  const at = new Date();
  const expectation: UpNextLaunchExpectation = {
    at: at.toISOString(),
    expiresAt: new Date(at.getTime() + LAUNCH_EXPECTATION_TTL_MS).toISOString(),
    deviceId: input.deviceId,
    deviceName: input.deviceName,
    haEntityIds: haEntitiesForAndroidTvDevice(input.deviceId),
    provider: input.provider,
    mediaId: input.mediaId,
    mediaType: input.mediaType,
    title: input.title,
    tmdbId: input.tmdbId ?? null,
    seasonNumber: input.seasonNumber ?? null,
    episodeNumber: input.episodeNumber ?? null,
  };
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PATH, JSON.stringify(expectation, null, 2));
  return expectation;
}

export function expectationAppliesToEntity(
  expectation: UpNextLaunchExpectation,
  entityId: string,
  appName?: string | null
): boolean {
  const id = entityId.toLowerCase();
  const listed = expectation.haEntityIds.some((e) => e.toLowerCase() === id);
  const fuzzy =
    expectation.deviceId.includes('rock-u') || expectation.deviceId.includes('rock_u')
      ? id.includes('rock_u')
      : expectation.deviceId.includes('game-room') || expectation.deviceId.includes('rivendell')
        ? id.includes('game_room') || id.includes('rivendell')
        : expectation.deviceId.includes('power')
          ? id.includes('power_crystal')
          : false;
  if (!listed && !fuzzy) return false;
  return providerMatchesApp(expectation.provider, appName);
}
