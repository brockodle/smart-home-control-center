import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runAssistantCommand } from './assistantCommandService.js';
import type { VoiceAssistantsConfig } from './voiceAssistantsConfig.js';
import { toPublicVoiceAssistants } from './voiceAssistantsConfig.js';

const baseConfig = (): VoiceAssistantsConfig => ({
  default: 'alexa',
  alexa: { enabled: true, defaultDevice: 'device-abc' },
  google: { enabled: true },
});

describe('toPublicVoiceAssistants', () => {
  it('hides device ids from the public config', () => {
    const pub = toPublicVoiceAssistants(baseConfig());
    assert.deepEqual(pub, {
      default: 'alexa',
      alexa: { enabled: true },
      google: { enabled: true },
    });
    assert.equal('defaultDevice' in (pub.alexa as object), false);
  });
});

describe('runAssistantCommand', () => {
  it('rejects invalid destination', async () => {
    const logs: unknown[] = [];
    const result = await runAssistantCommand(
      { destination: 'siri', command: 'play jazz' },
      {
        readConfig: baseConfig,
        log: (_m, meta) => logs.push(meta),
        now: (() => {
          let t = 0;
          return () => (t += 5);
        })(),
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 'invalid_destination');
    assert.equal(result.status, 400);
  });

  it('sanitizes wake words before routing to Alexa', async () => {
    let sent: { deviceId: string; command: string } | null = null;
    const result = await runAssistantCommand(
      { destination: 'alexa', command: 'Alexa, play jazz in the game room' },
      {
        readConfig: baseConfig,
        sendAlexa: async (deviceId, command) => {
          sent = { deviceId, command };
          return { ok: true, status: 200 };
        },
        log: () => undefined,
      }
    );
    assert.equal(result.ok, true);
    assert.equal(result.code, 'ok');
    assert.deepEqual(sent, {
      deviceId: 'device-abc',
      command: 'play jazz in the game room',
    });
  });

  it('routes Google commands', async () => {
    let command = '';
    const result = await runAssistantCommand(
      { destination: 'google', command: 'turn off the kitchen TV' },
      {
        readConfig: baseConfig,
        sendGoogle: async (text) => {
          command = text;
          return { ok: true, status: 200 };
        },
        log: () => undefined,
      }
    );
    assert.equal(result.ok, true);
    assert.equal(command, 'turn off the kitchen TV');
  });

  it('rejects disabled destinations', async () => {
    const result = await runAssistantCommand(
      { destination: 'google', command: 'play jazz' },
      {
        readConfig: () => ({
          default: 'alexa',
          alexa: { enabled: true, defaultDevice: 'x' },
          google: { enabled: false },
        }),
        log: () => undefined,
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 'google_disabled');
  });

  it('rejects Alexa when device is missing', async () => {
    const result = await runAssistantCommand(
      { destination: 'alexa', command: 'play jazz' },
      {
        readConfig: () => ({
          alexa: { enabled: true, defaultDevice: '' },
          google: { enabled: true },
        }),
        log: () => undefined,
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 'alexa_device_missing');
  });

  it('rejects empty commands after sanitization', async () => {
    const result = await runAssistantCommand(
      { destination: 'alexa', command: 'Alexa' },
      {
        readConfig: baseConfig,
        log: () => undefined,
      }
    );
    assert.equal(result.ok, false);
    assert.equal(result.code, 'empty_command');
  });

  it('logs destination duration and code without the command text', async () => {
    const logs: Array<Record<string, unknown>> = [];
    await runAssistantCommand(
      { destination: 'alexa', command: 'secret command text' },
      {
        readConfig: baseConfig,
        sendAlexa: async () => ({ ok: true, status: 200 }),
        log: (_msg, meta) => logs.push(meta),
      }
    );
    assert.equal(logs.length, 1);
    assert.equal(logs[0].destination, 'alexa');
    assert.equal(logs[0].code, 'ok');
    assert.equal(typeof logs[0].durationMs, 'number');
    assert.equal('command' in logs[0], false);
  });
});
