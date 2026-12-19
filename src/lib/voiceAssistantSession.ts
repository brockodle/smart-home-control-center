export type AssistantDestination = 'alexa' | 'google';

export const ASSISTANT_SESSION_KEY = 'touchscreen.voiceAssistant';

export type PublicVoiceAssistants = {
  default?: AssistantDestination;
  alexa?: { enabled?: boolean };
  google?: { enabled?: boolean };
};

/** Resolve assistant for UI: sessionStorage → config default → first enabled. */
export function resolveAssistantDestination(
  voice: PublicVoiceAssistants | undefined,
  sessionValue: string | null
): AssistantDestination | null {
  const alexaOn = Boolean(voice?.alexa?.enabled);
  const googleOn = Boolean(voice?.google?.enabled);
  if (!alexaOn && !googleOn) return null;

  const pick = (value: string | null | undefined): AssistantDestination | null => {
    if (value === 'alexa' && alexaOn) return 'alexa';
    if (value === 'google' && googleOn) return 'google';
    return null;
  };

  return (
    pick(sessionValue) ||
    pick(voice?.default) ||
    (alexaOn ? 'alexa' : null) ||
    (googleOn ? 'google' : null)
  );
}

export function readAssistantSession(
  storage: Pick<Storage, 'getItem'> | null = typeof sessionStorage !== 'undefined' ? sessionStorage : null
): string | null {
  try {
    return storage?.getItem(ASSISTANT_SESSION_KEY) ?? null;
  } catch {
    return null;
  }
}

export function writeAssistantSession(
  destination: AssistantDestination,
  storage: Pick<Storage, 'setItem'> | null = typeof sessionStorage !== 'undefined' ? sessionStorage : null
): void {
  try {
    storage?.setItem(ASSISTANT_SESSION_KEY, destination);
  } catch {
    // ignore quota / private mode
  }
}

/** Prevent double-submit while a request is already in flight. */
export function canSubmitAssistantCommand(command: string, sending: boolean): boolean {
  return !sending && Boolean(command.trim());
}
