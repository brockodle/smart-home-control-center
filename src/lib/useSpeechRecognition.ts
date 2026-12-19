import { useCallback, useEffect, useRef, useState } from 'react';

export type SpeechRecognitionStatus = 'idle' | 'listening' | 'stopping' | 'error';

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onstart: ((ev: Event) => void) | null;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorLike) => void) | null;
  onend: ((ev: Event) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
};

type SpeechRecognitionErrorLike = {
  error: string;
};

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(
  scope: Window | undefined = typeof window !== 'undefined' ? window : undefined
): SpeechRecognitionCtor | null {
  if (!scope) return null;
  const w = scope as Window & {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported(
  scope: Window | undefined = typeof window !== 'undefined' ? window : undefined
): boolean {
  return Boolean(getSpeechRecognitionCtor(scope));
}

export type SpeechRecognitionController = {
  supported: boolean;
  start: (handlers: {
    onStatus: (status: SpeechRecognitionStatus) => void;
    onInterim: (text: string) => void;
    onFinal: (text: string) => void;
    onError: (message: string) => void;
  }) => void;
  stop: () => void;
  cancel: () => void;
};

/** Testable SpeechRecognition wrapper (no React). */
export function createSpeechRecognitionController(
  ctor: SpeechRecognitionCtor | null = getSpeechRecognitionCtor()
): SpeechRecognitionController {
  let recognition: SpeechRecognitionLike | null = null;
  let cancelled = false;

  const cleanup = () => {
    if (!recognition) return;
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    recognition = null;
  };

  const safeStop = (mode: 'stop' | 'abort') => {
    const rec = recognition;
    if (!rec) return;
    try {
      if (mode === 'abort') rec.abort();
      else rec.stop();
    } catch {
      cleanup();
    }
  };

  return {
    supported: Boolean(ctor),
    start(handlers) {
      if (!ctor) {
        handlers.onError('Speech recognition is unavailable in this browser.');
        handlers.onStatus('error');
        return;
      }
      cancelled = true;
      safeStop('abort');
      cleanup();
      cancelled = false;

      recognition = new ctor();
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.lang = 'en-US';

      recognition.onstart = () => {
        if (!cancelled) handlers.onStatus('listening');
      };

      recognition.onresult = (event) => {
        if (cancelled) return;
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const piece = result[0]?.transcript || '';
          if (result.isFinal) finalText += piece;
          else interim += piece;
        }
        if (interim) handlers.onInterim(interim);
        if (finalText) handlers.onFinal(finalText.trim());
      };

      recognition.onerror = (event) => {
        if (cancelled) return;
        if (event.error === 'aborted' || event.error === 'no-speech') {
          handlers.onStatus('idle');
          return;
        }
        handlers.onError(event.error || 'recognition_error');
        handlers.onStatus('error');
      };

      recognition.onend = () => {
        if (!cancelled) handlers.onStatus('idle');
        cleanup();
      };

      try {
        handlers.onStatus('listening');
        recognition.start();
      } catch (err) {
        handlers.onError(err instanceof Error ? err.message : String(err));
        handlers.onStatus('error');
        cleanup();
      }
    },
    stop() {
      safeStop('stop');
    },
    cancel() {
      cancelled = true;
      safeStop('abort');
      cleanup();
    },
  };
}

export function useSpeechRecognition() {
  const controllerRef = useRef(createSpeechRecognitionController());
  const [supported] = useState(() => controllerRef.current.supported);
  const [status, setStatus] = useState<SpeechRecognitionStatus>('idle');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    return () => {
      controllerRef.current.cancel();
    };
  }, []);

  const startListening = useCallback(() => {
    setError('');
    setInterimTranscript('');
    setFinalTranscript('');
    controllerRef.current.start({
      onStatus: setStatus,
      onInterim: setInterimTranscript,
      onFinal: (text) => {
        setFinalTranscript(text);
        setInterimTranscript('');
      },
      onError: (message) => setError(message),
    });
  }, []);

  const stopListening = useCallback(() => {
    setStatus('stopping');
    controllerRef.current.stop();
  }, []);

  const cancelListening = useCallback(() => {
    controllerRef.current.cancel();
    setStatus('idle');
    setInterimTranscript('');
  }, []);

  const reset = useCallback(() => {
    controllerRef.current.cancel();
    setStatus('idle');
    setInterimTranscript('');
    setFinalTranscript('');
    setError('');
  }, []);

  return {
    supported,
    status,
    interimTranscript,
    finalTranscript,
    error,
    startListening,
    stopListening,
    cancelListening,
    reset,
  };
}
