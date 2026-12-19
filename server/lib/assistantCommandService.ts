import { sanitizeWakeWord } from './sanitizeWakeWord.js';
import { sendAlexaTextCommand, sendGoogleTextCommand, type HaServiceResult } from './assistantAdapters.js';
import {
  readVoiceAssistantsConfig,
  type AssistantDestination,
  type VoiceAssistantsConfig,
} from './voiceAssistantsConfig.js';

export type AssistantCommandRequest = {
  destination?: unknown;
  command?: unknown;
};

export type AssistantCommandResult = {
  ok: boolean;
  status: number;
  code: string;
  error?: string;
  destination?: AssistantDestination;
  durationMs: number;
};

export type AssistantCommandDeps = {
  readConfig?: () => VoiceAssistantsConfig;
  sendAlexa?: (deviceId: string, command: string) => Promise<HaServiceResult>;
  sendGoogle?: (command: string) => Promise<HaServiceResult>;
  now?: () => number;
  log?: (msg: string, meta: Record<string, unknown>) => void;
};

function isDestination(value: unknown): value is AssistantDestination {
  return value === 'alexa' || value === 'google';
}

export async function runAssistantCommand(
  body: AssistantCommandRequest,
  deps: AssistantCommandDeps = {}
): Promise<AssistantCommandResult> {
  const started = (deps.now || Date.now)();
  const log = deps.log || ((msg, meta) => console.log(msg, meta));
  const readConfig = deps.readConfig || readVoiceAssistantsConfig;

  const finish = (
    partial: Omit<AssistantCommandResult, 'durationMs'>
  ): AssistantCommandResult => {
    const durationMs = Math.max(0, (deps.now || Date.now)() - started);
    const result = { ...partial, durationMs };
    log('assistant-command', {
      destination: result.destination || body.destination,
      durationMs: result.durationMs,
      code: result.code,
      status: result.status,
    });
    return result;
  };

  if (!isDestination(body.destination)) {
    return finish({
      ok: false,
      status: 400,
      code: 'invalid_destination',
      error: 'destination must be "alexa" or "google"',
    });
  }

  const destination = body.destination;
  const rawCommand = typeof body.command === 'string' ? body.command : '';
  const command = sanitizeWakeWord(rawCommand);
  if (!command) {
    return finish({
      ok: false,
      status: 400,
      code: 'empty_command',
      error: 'command is required',
      destination,
    });
  }

  const voice = readConfig();
  if (destination === 'alexa') {
    if (!voice.alexa?.enabled) {
      return finish({
        ok: false,
        status: 503,
        code: 'alexa_disabled',
        error: 'Alexa assistant is disabled',
        destination,
      });
    }
    const deviceId = String(voice.alexa.defaultDevice || '').trim();
    if (!deviceId) {
      return finish({
        ok: false,
        status: 503,
        code: 'alexa_device_missing',
        error: 'Configure voiceAssistants.alexa.defaultDevice in config/services.json',
        destination,
      });
    }
    const send = deps.sendAlexa || ((id, text) => sendAlexaTextCommand(id, text));
    const r = await send(deviceId, command);
    if (!r.ok) {
      return finish({
        ok: false,
        status: r.status || 502,
        code: 'alexa_failed',
        error: r.error || 'Alexa command failed',
        destination,
      });
    }
    return finish({ ok: true, status: 200, code: 'ok', destination });
  }

  if (!voice.google?.enabled) {
    return finish({
      ok: false,
      status: 503,
      code: 'google_disabled',
      error: 'Google assistant is disabled',
      destination,
    });
  }
  const sendGoogle = deps.sendGoogle || ((text) => sendGoogleTextCommand(text));
  const r = await sendGoogle(command);
  if (!r.ok) {
    return finish({
      ok: false,
      status: r.status || 502,
      code: 'google_failed',
      error: r.error || 'Google command failed',
      destination,
    });
  }
  return finish({ ok: true, status: 200, code: 'ok', destination });
}
