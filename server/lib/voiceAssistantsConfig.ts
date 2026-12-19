import fs from 'node:fs';
import { CONFIG_PATH } from '../config.js';
import { toPublicLanCameras } from './lanCameras.js';

export type AssistantDestination = 'alexa' | 'google';

export type VoiceAssistantsConfig = {
  default?: AssistantDestination;
  alexa?: {
    enabled?: boolean;
    /** Home Assistant Alexa Devices device_id (never sent to the client). */
    defaultDevice?: string;
  };
  google?: {
    enabled?: boolean;
  };
};

export type PublicVoiceAssistantsConfig = {
  default: AssistantDestination;
  alexa: { enabled: boolean };
  google: { enabled: boolean };
};

export function readVoiceAssistantsConfig(): VoiceAssistantsConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as {
      voiceAssistants?: VoiceAssistantsConfig;
    };
    return raw.voiceAssistants || {};
  } catch {
    return {};
  }
}

/** Strip HA identifiers before exposing config to the browser. */
export function toPublicVoiceAssistants(
  voice: VoiceAssistantsConfig | undefined
): PublicVoiceAssistantsConfig {
  const defaultAssistant: AssistantDestination =
    voice?.default === 'google' ? 'google' : 'alexa';
  return {
    default: defaultAssistant,
    alexa: { enabled: Boolean(voice?.alexa?.enabled) },
    google: { enabled: Boolean(voice?.google?.enabled) },
  };
}

export function sanitizeServicesConfigForClient(raw: Record<string, unknown>): Record<string, unknown> {
  const out = { ...raw };
  const voice = (raw.voiceAssistants || {}) as VoiceAssistantsConfig;
  out.voiceAssistants = toPublicVoiceAssistants(voice);
  out.lanCameras = toPublicLanCameras(raw.lanCameras);
  return out;
}
