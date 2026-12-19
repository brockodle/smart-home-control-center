import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canSubmitAssistantCommand,
  resolveAssistantDestination,
  writeAssistantSession,
  readAssistantSession,
  ASSISTANT_SESSION_KEY,
} from './voiceAssistantSession.ts';
import {
  createSpeechRecognitionController,
  isSpeechRecognitionSupported,
  type SpeechRecognitionCtor,
} from './useSpeechRecognition.ts';

describe('resolveAssistantDestination', () => {
  const voice = {
    default: 'google' as const,
    alexa: { enabled: true },
    google: { enabled: true },
  };

  it('prefers session value over config default', () => {
    assert.equal(resolveAssistantDestination(voice, 'alexa'), 'alexa');
  });

  it('falls back to config default', () => {
    assert.equal(resolveAssistantDestination(voice, null), 'google');
  });

  it('skips disabled session destination', () => {
    assert.equal(
      resolveAssistantDestination(
        { default: 'alexa', alexa: { enabled: false }, google: { enabled: true } },
        'alexa'
      ),
      'google'
    );
  });

  it('returns null when nothing is enabled', () => {
    assert.equal(
      resolveAssistantDestination({ alexa: { enabled: false }, google: { enabled: false } }, 'alexa'),
      null
    );
  });
});

describe('assistant session storage', () => {
  it('reads and writes sessionStorage-compatible stores', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    writeAssistantSession('google', storage);
    assert.equal(store.get(ASSISTANT_SESSION_KEY), 'google');
    assert.equal(readAssistantSession(storage), 'google');
  });
});

describe('canSubmitAssistantCommand', () => {
  it('blocks empty or in-flight submissions', () => {
    assert.equal(canSubmitAssistantCommand('play jazz', false), true);
    assert.equal(canSubmitAssistantCommand('play jazz', true), false);
    assert.equal(canSubmitAssistantCommand('  ', false), false);
  });
});

describe('speech recognition support', () => {
  it('reports unsupported without SpeechRecognition', () => {
    assert.equal(isSpeechRecognitionSupported(undefined), false);
    const fakeWindow = {} as Window;
    assert.equal(isSpeechRecognitionSupported(fakeWindow), false);
  });

  it('starts and finalizes a mocked recognition session', () => {
    const events: string[] = [];
    type MockInstance = {
      onresult: ((ev: unknown) => void) | null;
      onend: ((ev: Event) => void) | null;
      start: () => void;
    };
    let instance: MockInstance | null = null;

    const Ctor = function MockSpeechRecognition(this: {
      continuous: boolean;
      interimResults: boolean;
      maxAlternatives: number;
      lang: string;
      onstart: ((ev: Event) => void) | null;
      onresult: ((ev: unknown) => void) | null;
      onerror: ((ev: unknown) => void) | null;
      onend: ((ev: Event) => void) | null;
      start: () => void;
      stop: () => void;
      abort: () => void;
    }) {
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 0;
      this.lang = '';
      this.onstart = null;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this.start = () => {
        events.push('start');
        this.onstart?.(new Event('start'));
      };
      this.stop = () => events.push('stop');
      this.abort = () => events.push('abort');
      instance = this;
    } as unknown as SpeechRecognitionCtor;

    const controller = createSpeechRecognitionController(Ctor);
    assert.equal(controller.supported, true);

    let finalText = '';
    controller.start({
      onStatus: (s) => events.push(`status:${s}`),
      onInterim: () => undefined,
      onFinal: (t) => {
        finalText = t;
      },
      onError: () => undefined,
    });

    assert.ok(instance);
    const rec = instance as MockInstance;
    rec.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: ' play jazz ' } }],
    });
    rec.onend?.(new Event('end'));

    assert.equal(finalText, 'play jazz');
    assert.ok(events.includes('status:listening'));
    assert.ok(events.includes('start'));
  });
});
