import { useEffect, useRef, useState } from 'react';
import Button from './Button';
import { api } from '../lib/api';
import { sanitizeWakeWord } from '../lib/sanitizeWakeWord';
import type { ServicesConfig } from '../lib/types';
import { useSpeechRecognition } from '../lib/useSpeechRecognition';
import {
  canSubmitAssistantCommand,
  readAssistantSession,
  resolveAssistantDestination,
  writeAssistantSession,
  type AssistantDestination,
} from '../lib/voiceAssistantSession';

function AlexaIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <circle cx="12" cy="12" r="11" fill="#00caff" />
      <path
        d="M6.5 14.2c2.2 2.4 8.8 2.4 11 0"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function GoogleAssistantIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      <circle cx="9" cy="10" r="5.2" fill="#4285F4" />
      <circle cx="17.2" cy="8.2" r="2.6" fill="#EA4335" />
      <circle cx="16.4" cy="15.2" r="3.1" fill="#FBBC05" />
      <circle cx="11.2" cy="17.6" r="1.7" fill="#34A853" />
    </svg>
  );
}

/** Compact single-line voice bar for the drawer user row. */
export default function VoiceCommandPanel() {
  const speech = useSpeechRecognition();
  const [voiceCfg, setVoiceCfg] = useState<ServicesConfig['voiceAssistants']>();
  const [destination, setDestination] = useState<AssistantDestination | null>(null);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [pickOverlay, setPickOverlay] = useState(false);
  const pendingCommandRef = useRef('');

  useEffect(() => {
    let cancelled = false;
    void api<ServicesConfig>('/api/health/config')
      .then((cfg) => {
        if (cancelled) return;
        setVoiceCfg(cfg.voiceAssistants);
        const next = resolveAssistantDestination(cfg.voiceAssistants, readAssistantSession());
        setDestination(next);
      })
      .catch(() => {
        if (!cancelled) setError('Voice config unavailable');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!speech.finalTranscript) return;
    const cleaned = sanitizeWakeWord(speech.finalTranscript);
    pendingCommandRef.current = cleaned;
    setCommand(cleaned);
    setError('');
    const alexaOn = Boolean(voiceCfg?.alexa?.enabled);
    const googleOn = Boolean(voiceCfg?.google?.enabled);
    if (alexaOn && googleOn) {
      setPickOverlay(true);
      return;
    }
    const only = alexaOn ? 'alexa' : googleOn ? 'google' : null;
    if (!only || !cleaned) return;
    setDestination(only);
    writeAssistantSession(only);
    setPickOverlay(false);
    void sendTo(only, cleaned);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- send once per final transcript
  }, [speech.finalTranscript, voiceCfg]);

  const clearAll = () => {
    speech.reset();
    pendingCommandRef.current = '';
    setCommand('');
    setError('');
    setPickOverlay(false);
  };

  const sendTo = async (dest: AssistantDestination, text: string) => {
    const cleaned = sanitizeWakeWord(text);
    if (!cleaned) {
      setError('Enter a command');
      return;
    }
    setSending(true);
    setError('');
    setPickOverlay(false);
    try {
      await api('/api/assistant-command', {
        method: 'POST',
        body: JSON.stringify({ destination: dest, command: cleaned }),
      });
      pendingCommandRef.current = '';
      setCommand('');
      speech.reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  /** Icon pick always auto-sends the pending spoken/typed command. */
  const pickAssistant = (next: AssistantDestination) => {
    setDestination(next);
    writeAssistantSession(next);
    const text = pendingCommandRef.current || command;
    void sendTo(next, text);
  };

  const send = async () => {
    if (pickOverlay) {
      setError('Pick Alexa or Google');
      return;
    }
    if (!destination || !canSubmitAssistantCommand(command, sending)) return;
    await sendTo(destination, command);
  };

  const alexaOn = Boolean(voiceCfg?.alexa?.enabled);
  const googleOn = Boolean(voiceCfg?.google?.enabled);
  const listening = speech.status === 'listening' || speech.status === 'stopping';
  const displayTranscript = listening ? speech.interimTranscript || command : command;

  if (!alexaOn && !googleOn) return null;

  return (
    <div className="nav__voice" aria-label="Voice commands" title={error || undefined}>
      <div className="nav__voice-main">
        <button
          type="button"
          className={`nav__voice-mic${listening ? ' nav__voice-mic--listening' : ''}`}
          disabled={!speech.supported || sending}
          aria-label={listening ? 'Cancel listening' : 'Start listening'}
          title={
            !speech.supported
              ? 'Speech recognition is unavailable in this browser.'
              : listening
                ? 'Cancel'
                : 'Speak'
          }
          onClick={() => {
            if (listening) speech.cancelListening();
            else {
              setPickOverlay(false);
              speech.startListening();
            }
          }}
        >
          <span className="nav__voice-mic-icon" aria-hidden />
        </button>

        <div className="nav__voice-field">
          <input
            type="text"
            className="nav__voice-input"
            value={displayTranscript}
            placeholder={listening ? 'Listening…' : error ? error : 'Command…'}
            disabled={listening || sending || pickOverlay}
            onChange={(e) => {
              pendingCommandRef.current = e.target.value;
              setCommand(e.target.value);
              setPickOverlay(false);
              setError('');
            }}
          />
          {pickOverlay ? (
            <div className="nav__voice-pick" role="group" aria-label="Choose assistant">
              {alexaOn ? (
                <button
                  type="button"
                  className="nav__voice-pick-btn"
                  aria-label="Send with Alexa"
                  disabled={sending}
                  onClick={() => pickAssistant('alexa')}
                >
                  <AlexaIcon />
                </button>
              ) : null}
              {googleOn ? (
                <button
                  type="button"
                  className="nav__voice-pick-btn"
                  aria-label="Send with Google"
                  disabled={sending}
                  onClick={() => pickAssistant('google')}
                >
                  <GoogleAssistantIcon />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="nav__voice-actions">
        <Button
          size="small"
          variant="gold"
          className="nav__voice-send"
          disabled={
            pickOverlay ||
            !destination ||
            !canSubmitAssistantCommand(command, sending) ||
            listening
          }
          onClick={() => void send()}
        >
          {sending ? '…' : 'Send'}
        </Button>
        <Button size="small" className="nav__voice-clear" disabled={sending} onClick={clearAll}>
          Clear
        </Button>
      </div>
    </div>
  );
}
