import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { KIOSK_MQ, MOBILE_MQ } from './useMediaQuery';
import { caretIndexFromPoint, moveCaret } from './oskCaret';

export type OskTarget = HTMLInputElement | HTMLTextAreaElement;
export type OskMode = 'off' | 'full' | 'prompt';

type OskState = {
  visible: boolean;
  /** Dock system active (in-app keyboard on kiosk + mobile). */
  enabled: boolean;
  mode: OskMode;
  /** True when the in-app key grid should render. */
  showKeyboard: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  source: OskTarget | null;
  proxy: OskTarget | null;
  registerProxy: (el: OskTarget | null) => void;
  dockHeight: number;
  setDockHeight: (px: number) => void;
  /** Bottom offset (legacy prompt inset; unused when full OSK suppresses native IME). */
  dockBottom: number;
  insertText: (text: string) => void;
  backspace: () => void;
  commit: () => void;
  pressEnter: () => void;
  /** Prompt mode: mirror proxy value into the source field while typing. */
  syncProxyToSource: () => void;
  /** Move the proxy caret left/right (touch chevrons). */
  moveCursor: (delta: number) => void;
  /** Place the proxy caret at a screen point (tap in the edit field). */
  placeCaretAtPoint: (clientX: number, clientY: number) => void;
};

const OskContext = createContext<OskState | null>(null);

const suppressBlurCloseRef = { current: false };
const OSK_IM_ATTR = 'data-osk-im';

export function suppressOskBlurClose(active: boolean) {
  suppressBlurCloseRef.current = active;
}

export function isKioskViewport(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(KIOSK_MQ).matches;
}

export function isMobilePromptViewport(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia(MOBILE_MQ).matches &&
    !window.matchMedia(KIOSK_MQ).matches
  );
}

export function resolveOskMode(): OskMode {
  if (typeof window === 'undefined') return 'off';
  // Kiosk + phone: in-app keyboard; suppress OS IME via inputmode=none.
  if (isKioskViewport() || isMobilePromptViewport()) return 'full';
  return 'off';
}

function isOskProxy(el: Element): boolean {
  return el instanceof HTMLElement && el.dataset.oskProxy === '1';
}

function isEditableTarget(el: EventTarget | null): el is OskTarget {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return false;
  if (isOskProxy(el)) return false;
  if (el.disabled || el.readOnly) return false;
  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    if (
      type === 'button' ||
      type === 'submit' ||
      type === 'reset' ||
      type === 'checkbox' ||
      type === 'radio' ||
      type === 'file' ||
      type === 'hidden' ||
      type === 'color' ||
      type === 'range'
    ) {
      return false;
    }
  }
  return true;
}

/** Priority / short numeric fields: select-all so the next key replaces, not appends. */
function wantsSelectAllOnArm(el: OskTarget): boolean {
  if (el.classList.contains('upnext-rail__priority')) return true;
  if (el.inputMode === 'numeric' || el.inputMode === 'decimal') return true;
  if (el instanceof HTMLInputElement) {
    if (el.type === 'number') return true;
    if (el.pattern === '[0-9]*' || el.pattern === '\\d*') return true;
  }
  return false;
}

function suppressNativeKeyboard(el: OskTarget) {
  if (el.hasAttribute(OSK_IM_ATTR)) return;
  el.setAttribute(OSK_IM_ATTR, el.getAttribute('inputmode') ?? '');
  el.setAttribute('inputmode', 'none');
}

function restoreNativeKeyboard(el: OskTarget) {
  if (!el.hasAttribute(OSK_IM_ATTR)) return;
  const prev = el.getAttribute(OSK_IM_ATTR);
  el.removeAttribute(OSK_IM_ATTR);
  if (prev) el.setAttribute('inputmode', prev);
  else el.removeAttribute('inputmode');
}

function setNativeValue(el: OskTarget, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  desc?.set?.call(el, value);
  const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker;
  tracker?.setValue(value === '' ? ' ' : '');
}

function dispatchInput(el: OskTarget) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function syncOskChrome(dockHeight: number, open: boolean) {
  const pad = open ? Math.max(0, dockHeight) : 0;
  document.documentElement.style.setProperty('--osk-dock-pad', `${pad}px`);
  document.documentElement.classList.toggle('osk-open', open && pad > 0);
}

function readKeyboardInsetEnv(): number {
  try {
    const probe = document.createElement('div');
    probe.style.cssText =
      'position:fixed;visibility:hidden;pointer-events:none;bottom:0;height:env(keyboard-inset-height, 0px);';
    document.documentElement.appendChild(probe);
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    return Number.isFinite(h) ? Math.round(h) : 0;
  } catch {
    return 0;
  }
}

function estimateKeyboardInset(): number {
  const vh = window.innerHeight || 0;
  if (vh <= 0) return 280;
  return Math.round(Math.min(vh * 0.42, 320));
}

function measureNativeKeyboardInset(opts?: { allowEstimate?: boolean }): number {
  const vk = (
    navigator as Navigator & {
      virtualKeyboard?: { boundingRect?: DOMRect };
    }
  ).virtualKeyboard;
  const vkH = Math.round(vk?.boundingRect?.height || 0);
  if (vkH > 0) return vkH;

  const vv = window.visualViewport;
  let inset = 0;
  if (vv) {
    // Gap between layout viewport bottom and visual viewport bottom ≈ soft keyboard.
    inset = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
  }
  inset = Math.max(inset, readKeyboardInsetEnv());
  if (inset >= 80) return Math.round(inset);
  if (opts?.allowEstimate) return estimateKeyboardInset();
  return Math.round(inset);
}

export function OskProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<OskMode>(() => resolveOskMode());
  const [visible, setVisible] = useState(false);
  const [source, setSource] = useState<OskTarget | null>(null);
  const [proxy, setProxy] = useState<OskTarget | null>(null);
  const [dockHeight, setDockHeight] = useState(0);
  const [dockBottom, setDockBottom] = useState(0);
  const blurTimer = useRef<number | null>(null);
  const userClosed = useRef(false);
  const sourceRef = useRef<OskTarget | null>(null);
  const proxyRef = useRef<OskTarget | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const enabled = mode !== 'off';
  const showKeyboard = mode === 'full';

  const registerProxy = useCallback((el: OskTarget | null) => {
    proxyRef.current = el;
    setProxy(el);
  }, []);

  useEffect(() => {
    const vk = (
      navigator as Navigator & {
        virtualKeyboard?: { overlaysContent: boolean };
      }
    ).virtualKeyboard;
    if (vk) vk.overlaysContent = true;
  }, []);

  useEffect(() => {
    const kioskMq = window.matchMedia(KIOSK_MQ);
    const mobileMq = window.matchMedia(MOBILE_MQ);
    const sync = () => {
      const next = resolveOskMode();
      setMode(next);
      if (next === 'off') {
        setVisible(false);
        setDockBottom(0);
        if (sourceRef.current) restoreNativeKeyboard(sourceRef.current);
        sourceRef.current = null;
        setSource(null);
        syncOskChrome(0, false);
      }
    };
    sync();
    kioskMq.addEventListener('change', sync);
    mobileMq.addEventListener('change', sync);
    return () => {
      kioskMq.removeEventListener('change', sync);
      mobileMq.removeEventListener('change', sync);
    };
  }, []);

  // Keep prompt dock above the native soft keyboard on mobile.
  useEffect(() => {
    if (mode !== 'prompt' || !visible) {
      setDockBottom(0);
      return;
    }
    let raf = 0;
    const update = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        const proxyFocused =
          Boolean(proxyRef.current) && document.activeElement === proxyRef.current;
        setDockBottom(measureNativeKeyboardInset({ allowEstimate: proxyFocused || visible }));
      });
    };
    update();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    const vk = (
      navigator as Navigator & {
        virtualKeyboard?: EventTarget & { boundingRect?: DOMRect };
      }
    ).virtualKeyboard;
    vk?.addEventListener?.('geometrychange', update);
    const onFocus = () => update();
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onFocus);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      vk?.removeEventListener?.('geometrychange', update);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onFocus);
    };
  }, [mode, visible]);

  const open = useCallback(() => {
    if (modeRef.current === 'off') return;
    userClosed.current = false;
    setVisible(true);
  }, []);

  const close = useCallback(() => {
    userClosed.current = true;
    setVisible(false);
    setDockBottom(0);
  }, []);

  const toggle = useCallback(() => {
    if (modeRef.current !== 'full') {
      setVisible(false);
      return;
    }
    setVisible((v) => {
      const next = !v;
      userClosed.current = !next;
      return next;
    });
  }, []);

  const focusProxy = useCallback((opts?: { selectAll?: boolean }) => {
    const el = proxyRef.current;
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      const len = el.value.length;
      if (opts?.selectAll) el.setSelectionRange(0, len);
      else el.setSelectionRange(len, len);
    } catch {
      try {
        el.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  }, []);

  const moveCursor = useCallback((delta: number) => {
    const el = proxyRef.current;
    if (!el) return;
    moveCaret(el, delta);
  }, []);

  const placeCaretAtPoint = useCallback((clientX: number, clientY: number) => {
    const el = proxyRef.current;
    if (!el) return;
    const pos = caretIndexFromPoint(el, clientX, clientY);
    try {
      el.focus({ preventScroll: true });
      el.setSelectionRange(pos, pos);
    } catch {
      /* ignore */
    }
  }, []);

  /** Keep the page field in lockstep so controlled React inputs don't fight the proxy. */
  const mirrorProxyToSource = useCallback((value: string) => {
    const src = sourceRef.current;
    if (!src) return;
    setNativeValue(src, value);
    dispatchInput(src);
  }, []);

  const insertText = useCallback((text: string) => {
    const el = proxyRef.current;
    if (!el) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const next = el.value.slice(0, start) + text + el.value.slice(end);
    const caret = start + text.length;
    setNativeValue(el, next);
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* ignore */
    }
    dispatchInput(el);
    mirrorProxyToSource(next);
  }, [mirrorProxyToSource]);

  const backspace = useCallback(() => {
    const el = proxyRef.current;
    if (!el) return;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    let next: string;
    let caret: number;
    if (start !== end) {
      next = el.value.slice(0, start) + el.value.slice(end);
      caret = start;
    } else if (start > 0) {
      next = el.value.slice(0, start - 1) + el.value.slice(end);
      caret = start - 1;
    } else {
      return;
    }
    setNativeValue(el, next);
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      /* ignore */
    }
    dispatchInput(el);
    mirrorProxyToSource(next);
  }, [mirrorProxyToSource]);

  const commit = useCallback(() => {
    const src = sourceRef.current;
    const draft = proxyRef.current;
    if (!src) {
      close();
      return;
    }

    const value = draft?.value ?? src.value;
    setNativeValue(src, value);
    dispatchInput(src);

    if (!(src instanceof HTMLTextAreaElement)) {
      const keyInit: KeyboardEventInit = {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
      };
      const allowed = src.dispatchEvent(new KeyboardEvent('keydown', keyInit));
      src.dispatchEvent(new KeyboardEvent('keypress', keyInit));
      src.dispatchEvent(new KeyboardEvent('keyup', keyInit));

      if (allowed) {
        const form = src.form;
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      }
    }

    try {
      src.blur();
    } catch {
      /* ignore */
    }
    close();
  }, [close]);

  const pressEnter = useCallback(() => {
    const src = sourceRef.current;
    if (src instanceof HTMLTextAreaElement) {
      insertText('\n');
      return;
    }
    commit();
  }, [commit, insertText]);

  /** Live-sync proxy → source (prompt mode typing via native keyboard). */
  const syncProxyToSource = useCallback(() => {
    const src = sourceRef.current;
    const draft = proxyRef.current;
    if (!src || !draft) return;
    setNativeValue(src, draft.value);
    dispatchInput(src);
  }, []);

  useEffect(() => {
    const armField = (el: OskTarget) => {
      if (isOskProxy(el)) return;
      if (el.closest?.('.osk')) return;
      const currentMode = modeRef.current;
      if (currentMode === 'off') return;

      if (sourceRef.current && sourceRef.current !== el) {
        restoreNativeKeyboard(sourceRef.current);
      }
      // Kiosk: suppress native KB on the page field. Prompt mode: leave native alone on proxy.
      if (currentMode === 'full') suppressNativeKeyboard(el);

      sourceRef.current = el;
      setSource(el);
      userClosed.current = false;
      if (blurTimer.current) {
        window.clearTimeout(blurTimer.current);
        blurTimer.current = null;
      }
      setVisible(true);

      requestAnimationFrame(() => {
        try {
          el.blur();
        } catch {
          /* ignore */
        }
        focusProxy({ selectAll: wantsSelectAllOnArm(el) });
      });
    };

    const onFocusIn = (e: FocusEvent) => {
      if (!isEditableTarget(e.target)) return;
      armField(e.target);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (modeRef.current !== 'full') return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest('.osk')) return;
      if (!isEditableTarget(t)) return;
      e.preventDefault();
      suppressNativeKeyboard(t);
      armField(t);
    };

    const onFocusOut = (e: FocusEvent) => {
      if (!isEditableTarget(e.target) && !(e.target instanceof Element && isOskProxy(e.target as Element))) {
        return;
      }
      if (suppressBlurCloseRef.current) return;
      const next = e.relatedTarget;
      if (next instanceof Element && next.closest('.osk, .osk-fab, .nav__osk-toggle')) return;

      // Prompt mode: closing when focus leaves the dock (native KB dismiss).
      if (modeRef.current === 'prompt' && e.target instanceof Element && isOskProxy(e.target)) {
        if (blurTimer.current) window.clearTimeout(blurTimer.current);
        blurTimer.current = window.setTimeout(() => {
          if (suppressBlurCloseRef.current) return;
          const active = document.activeElement;
          if (active instanceof Element && active.closest('.osk')) return;
          // Commit draft then close.
          const src = sourceRef.current;
          const draft = proxyRef.current;
          if (src && draft) {
            setNativeValue(src, draft.value);
            dispatchInput(src);
          }
          userClosed.current = true;
          setVisible(false);
          setDockBottom(0);
        }, 120);
      }
    };

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusout', onFocusOut);
      if (blurTimer.current) window.clearTimeout(blurTimer.current);
      if (sourceRef.current) restoreNativeKeyboard(sourceRef.current);
    };
  }, [focusProxy]);

  useEffect(() => {
    if (!visible || !enabled) {
      syncOskChrome(0, false);
      return;
    }
    // Prompt mode uses visualViewport bottom offset — don't pad the page for kiosk dock height.
    if (mode === 'full') syncOskChrome(dockHeight, true);
    else syncOskChrome(0, false);
    requestAnimationFrame(() => focusProxy());
  }, [visible, enabled, dockHeight, source, focusProxy, mode]);

  useEffect(() => {
    return () => {
      document.documentElement.style.removeProperty('--osk-dock-pad');
      document.documentElement.classList.remove('osk-open');
    };
  }, []);

  const value = useMemo(
    () => ({
      visible: enabled && visible,
      enabled,
      mode,
      showKeyboard,
      open,
      close,
      toggle,
      source,
      proxy,
      registerProxy,
      dockHeight,
      setDockHeight,
      dockBottom,
      insertText,
      backspace,
      commit,
      pressEnter,
      syncProxyToSource,
      moveCursor,
      placeCaretAtPoint,
    }),
    [
      visible,
      enabled,
      mode,
      showKeyboard,
      open,
      close,
      toggle,
      source,
      proxy,
      registerProxy,
      dockHeight,
      dockBottom,
      insertText,
      backspace,
      commit,
      pressEnter,
      syncProxyToSource,
      moveCursor,
      placeCaretAtPoint,
    ]
  );

  return <OskContext.Provider value={value}>{children}</OskContext.Provider>;
}

export function useOsk(): OskState {
  const ctx = useContext(OskContext);
  if (!ctx) throw new Error('useOsk must be used within OskProvider');
  return ctx;
}
