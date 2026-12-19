/**
 * Schedule UI work so data paint, image decode, theme vars, and flourishes
 * don't compete on the same frames.
 */

type IdleWindow = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  cancelIdleCallback?: (id: number) => void;
};

/** After the next paint (double rAF), run on a short idle window. */
export function afterPaintThenIdle(fn: () => void, idleTimeoutMs = 200): () => void {
  let cancelled = false;
  let idleId: number | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const win = window as IdleWindow;
  const outer = requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (cancelled) return;
      const run = () => {
        if (!cancelled) fn();
      };
      if (typeof win.requestIdleCallback === 'function') {
        idleId = win.requestIdleCallback(run, { timeout: idleTimeoutMs });
      } else {
        timeoutId = setTimeout(run, 48);
      }
    });
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(outer);
    if (idleId != null && typeof win.cancelIdleCallback === 'function') {
      win.cancelIdleCallback(idleId);
    }
    if (timeoutId != null) clearTimeout(timeoutId);
  };
}

/** Yield the main thread so interaction/paint can finish before heavy work. */
export function yieldToMain(timeoutMs = 48): Promise<void> {
  return new Promise((resolve) => {
    const win = window as IdleWindow;
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(() => resolve(), { timeout: timeoutMs });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * After the active-row class has painted, wait out its CSS transition before
 * starting background work (detail fetch, fab relocate, etc.).
 * Default 240ms matches `.upnext-rail__item` selection transition.
 */
export function afterSelectionTransition(fn: () => void, transitionMs = 240): () => void {
  let cancelled = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const outer = requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (cancelled) return;
      if (transitionMs <= 0) {
        fn();
        return;
      }
      timeoutId = setTimeout(() => {
        if (!cancelled) fn();
      }, transitionMs);
    });
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(outer);
    if (timeoutId != null) clearTimeout(timeoutId);
  };
}

/**
 * Schedule low-priority work after paint + a longer idle window.
 * Prefer this for polls/prefetch so Canvas/WebGL animation frames stay smooth.
 */
export function runWhenTrulyIdle(fn: () => void, idleTimeoutMs = 900): () => void {
  return afterPaintThenIdle(fn, idleTimeoutMs);
}

/**
 * After paint + idle, wait `settleMs` more before running.
 * Use for final flourishes (fab cue, etc.) once theme/content have settled.
 */
export function afterSettle(fn: () => void, settleMs = 1600, idleTimeoutMs = 120): () => void {
  let cancelled = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const cancelIdle = afterPaintThenIdle(() => {
    if (cancelled) return;
    timeoutId = setTimeout(() => {
      if (!cancelled) fn();
    }, settleMs);
  }, idleTimeoutMs);
  return () => {
    cancelled = true;
    cancelIdle();
    if (timeoutId != null) clearTimeout(timeoutId);
  };
}
