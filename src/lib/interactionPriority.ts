/**
 * Interaction-first loading policy (mobile + kiosk).
 *
 * Priority:
 * 1. Interaction chrome (selection, nav, page-enter)
 * 2. Wait for that transition — no fetch/theme/prefetch
 * 3. Content load (or cache-only if region hidden)
 * 4. Secondary UI (fab, Reveal, clamps)
 * 5. Theme / flourishes last (only when in scope)
 *
 * See also: `.cursor/rules/interaction-first-loading.mdc`
 */

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { PosterTheme } from './posterTheme';
import {
  afterPaintThenIdle,
  afterSelectionTransition,
  yieldToMain,
  runWhenTrulyIdle,
} from './scheduleUi';

export { afterPaintThenIdle, afterSelectionTransition, yieldToMain, runWhenTrulyIdle };

/** Timings aligned to CSS (selection ::before, page-enter animation). */
export const INTERACTION_MS = {
  selection: 240,
  pageEnter: 380,
  mountIdle: 120,
} as const;

/**
 * Top-level app section for page-enter / PageTransition.
 * Subroutes (e.g. Jellyfin Music letter, Smart Home rooms) share one key so
 * in-page nav chrome stays mounted and does not remount-fade.
 */
export function pageEnterKeyFromPath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '') || '/';
  if (trimmed === '/') return '/';
  const seg = trimmed.split('/').filter(Boolean)[0] || '';
  return seg ? `/${seg}` : '/';
}

/**
 * Kill switch for Up Next / Gamebase poster → shell theming (step 5).
 * Flip to false if selection hitch returns after re-enabling.
 */
export const ENABLE_POSTER_SHELL_THEME = true;

/** True while a selection/nav gate should stall background prefetch/polls. */
let interactionPaused = false;

export function isInteractionPaused(): boolean {
  return interactionPaused;
}

export function setInteractionPaused(paused: boolean) {
  interactionPaused = paused;
}

/** Reactively pause background work while `paused` is true. */
export function useInteractionPause(paused: boolean) {
  useEffect(() => {
    setInteractionPaused(paused);
    return () => setInteractionPaused(false);
  }, [paused]);
}

/**
 * Becomes true after the route's page-enter chrome has finished
 * (double rAF + pageEnter ms). Use to defer initial data loads.
 */
export function usePageEnterGate(transitionMs = INTERACTION_MS.pageEnter): boolean {
  const { pathname } = useLocation();
  const pageKey = pageEnterKeyFromPath(pathname);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setReady(false);
    return afterSelectionTransition(() => setReady(true), transitionMs);
  }, [pageKey, transitionMs]);

  return ready;
}

/**
 * Run `load` once after page-enter gate + optional idle.
 * Cleanup cancels the scheduled start; `load` should use its own abort/gen.
 */
export function useMountAfterInteraction(
  load: () => void | (() => void),
  opts?: { idleMs?: number; enabled?: boolean }
) {
  const pageReady = usePageEnterGate();
  const loadRef = useRef(load);
  loadRef.current = load;
  const enabled = opts?.enabled !== false;
  const idleMs = opts?.idleMs ?? INTERACTION_MS.mountIdle;

  useEffect(() => {
    if (!enabled || !pageReady) return;
    let cleanup: void | (() => void);
    const cancel = afterPaintThenIdle(() => {
      cleanup = loadRef.current();
    }, idleMs);
    return () => {
      cancel();
      if (typeof cleanup === 'function') cleanup();
    };
  }, [enabled, pageReady, idleMs]);
}

type GatedDetailOpts<T> = {
  contentId: string;
  /** When false, fetch/cache still run but React content state is not updated. */
  paintUi: boolean;
  getCached: (id: string) => T | undefined;
  fetchBundle: (id: string) => Promise<T>;
  commitUi: (bundle: T) => void;
  clearUi?: () => void;
  onSettle?: () => void;
  onError?: (err: unknown) => void;
  setLoading?: (loading: boolean) => void;
};

/**
 * Shared contentId detail loader: always warm cache; paint React only when paintUi;
 * signal settle (fab) after commit via double rAF.
 */
export function useGatedDetailLoad<T>(opts: GatedDetailOpts<T>) {
  const {
    contentId,
    paintUi,
    getCached,
    fetchBundle,
    commitUi,
    clearUi,
    onSettle,
    onError,
    setLoading,
  } = opts;

  const getCachedRef = useRef(getCached);
  const fetchRef = useRef(fetchBundle);
  const commitRef = useRef(commitUi);
  const clearRef = useRef(clearUi);
  const settleRef = useRef(onSettle);
  const errorRef = useRef(onError);
  const loadingRef = useRef(setLoading);
  getCachedRef.current = getCached;
  fetchRef.current = fetchBundle;
  commitRef.current = commitUi;
  clearRef.current = clearUi;
  settleRef.current = onSettle;
  errorRef.current = onError;
  loadingRef.current = setLoading;

  useEffect(() => {
    if (!contentId) {
      if (paintUi) clearRef.current?.();
      return;
    }

    let cancelled = false;
    let cancelSettle: (() => void) | null = null;

    const signalSettle = () => {
      cancelSettle?.();
      let settleRaf = 0;
      cancelSettle = () => {
        if (settleRaf) cancelAnimationFrame(settleRaf);
      };
      settleRaf = requestAnimationFrame(() => {
        settleRaf = requestAnimationFrame(() => {
          if (!cancelled) settleRef.current?.();
        });
      });
    };

    const commit = (bundle: T) => {
      if (paintUi) {
        commitRef.current(bundle);
        loadingRef.current?.(false);
      }
      signalSettle();
    };

    const cached = getCachedRef.current(contentId);
    if (cached) {
      commit(cached);
      return () => {
        cancelled = true;
        cancelSettle?.();
      };
    }

    if (paintUi) loadingRef.current?.(true);

    void (async () => {
      try {
        const bundle = await fetchRef.current(contentId);
        if (cancelled) return;
        commit(bundle);
      } catch (err) {
        if (!cancelled && paintUi) {
          errorRef.current?.(err);
          loadingRef.current?.(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      cancelSettle?.();
    };
  }, [contentId, paintUi]);
}

/** Double-rAF helper for settle signals outside the gated hook. */
export function afterContentPaint(fn: () => void): () => void {
  let cancelled = false;
  let outer = 0;
  let inner = 0;
  outer = requestAnimationFrame(() => {
    inner = requestAnimationFrame(() => {
      if (!cancelled) fn();
    });
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(outer);
    cancelAnimationFrame(inner);
  };
}

type LatePosterShellOpts = {
  settleGen: number;
  itemId: string | undefined;
  ensureTheme: () => Promise<PosterTheme | null>;
  setPosterTheme: (theme: PosterTheme | null) => void;
  setContentTheme: (theme: PosterTheme | null) => void;
};

/**
 * Step 5 — poster → stage → shell theme after content settle.
 * Runs on kiosk and mobile list (shell remaps --bg-dark/--accent so the rail
 * follows). Never starts during selection chrome — only after settleGen.
 */
export function useLatePosterShellTheme({
  settleGen,
  itemId,
  ensureTheme,
  setPosterTheme,
  setContentTheme,
}: LatePosterShellOpts) {
  const ensureRef = useRef(ensureTheme);
  ensureRef.current = ensureTheme;

  useEffect(() => {
    if (!ENABLE_POSTER_SHELL_THEME || !settleGen || !itemId) return;

    let cancelled = false;
    let cancelWait: (() => void) | null = null;

    cancelWait = afterPaintThenIdle(() => {
      if (cancelled) return;
      void ensureRef.current().then((theme) => {
        if (cancelled) return;
        setPosterTheme(theme);
        cancelWait = afterPaintThenIdle(() => {
          if (cancelled) return;
          setContentTheme(theme);
        }, 100);
      });
    }, 80);

    return () => {
      cancelled = true;
      cancelWait?.();
    };
  }, [settleGen, itemId, setPosterTheme, setContentTheme]);

  useEffect(() => () => setContentTheme(null), [setContentTheme]);
}
