import { useEffect, useRef } from 'react';
import { toggleDevDebugPanel } from '../lib/devDebug';

/** Ctrl/Cmd+Shift+D — open debug panel. */
export const DEV_DEBUG_KEY_HINT = 'Ctrl/⌘ + Shift + D';

/** Five quick taps in the bottom-right corner (kiosk-friendly). */
export const DEV_DEBUG_GESTURE_HINT = '5× tap bottom-right corner';
const CORNER_PX = 72;
const TAP_WINDOW_MS = 2600;
const TAP_NEED = 5;

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return t.isContentEditable;
}

/**
 * Global hotkeys + kiosk corner gesture to open the debug panel.
 * Mount once under the authenticated shell.
 */
export function useDevDebugTriggers(enabled = true): { keyHint: string; gestureHint: string } {
  const tapsRef = useRef<{ t: number; n: number }>({ t: 0, n: 0 });

  useEffect(() => {
    if (!enabled) return;

    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || !e.shiftKey) return;
      if (e.key !== 'd' && e.key !== 'D') return;
      e.preventDefault();
      toggleDevDebugPanel();
    };

    const onPointer = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (e.clientX < w - CORNER_PX || e.clientY < h - CORNER_PX) {
        tapsRef.current = { t: 0, n: 0 };
        return;
      }
      const now = performance.now();
      if (now - tapsRef.current.t > TAP_WINDOW_MS) {
        tapsRef.current = { t: now, n: 1 };
      } else {
        tapsRef.current = { t: tapsRef.current.t, n: tapsRef.current.n + 1 };
      }
      if (tapsRef.current.n >= TAP_NEED) {
        tapsRef.current = { t: 0, n: 0 };
        toggleDevDebugPanel(true);
      }
    };

    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPointer, true);
    };
  }, [enabled]);

  return { keyHint: DEV_DEBUG_KEY_HINT, gestureHint: DEV_DEBUG_GESTURE_HINT };
}
