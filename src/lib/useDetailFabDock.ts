import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

type FabPhase = 'idle' | 'out' | 'in';

type Opts = {
  enabled: boolean;
  open: boolean;
  selectedId: string;
  /**
   * Bumps after detail content for the gated contentId has settled.
   * Fab relocate runs only on this signal — never on selectedId alone.
   */
  settleGen: number;
  /** Row data attribute, e.g. `data-upnext-id` or `data-gamebase-id`. */
  rowAttr: string;
};

/**
 * Dock the mobile detail chevron to the selected list row.
 * Initial mount: snap over the current selection.
 * Later: wait for content settleGen, then immediately fade out → move → fade in.
 */
export function useDetailFabDock({
  enabled,
  open,
  selectedId,
  settleGen,
  rowAttr,
}: Opts): { style: CSSProperties | undefined; phaseClass: string } {
  const [dockId, setDockId] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const [phase, setPhase] = useState<FabPhase>('idle');

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const dockIdRef = useRef(dockId);
  dockIdRef.current = dockId;

  const measure = useCallback(
    (id: string) => {
      const el = document.querySelector(`[${rowAttr}="${CSS.escape(id)}"]`) as HTMLElement | null;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      // Sit in the row’s trailing gutter (remove “x” sits left of this).
      const right = Math.max(6, window.innerWidth - rect.right + 2);
      return { top: rect.top + rect.height / 2, right };
    },
    [rowAttr]
  );

  // Snap to selection on first paint / when undocked.
  useLayoutEffect(() => {
    if (!enabled || open || !selectedId) return;
    if (dockId) return;
    const next = measure(selectedId);
    if (!next) return;
    setPos(next);
    setDockId(selectedId);
  }, [enabled, open, selectedId, dockId, measure]);

  // Keep docked fab glued to its row while scrolling/resizing.
  useEffect(() => {
    if (!enabled || open || !dockId) return;
    const sync = () => {
      const next = measure(dockId);
      if (next) setPos(next);
    };
    sync();
    window.addEventListener('scroll', sync, true);
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('scroll', sync, true);
      window.removeEventListener('resize', sync);
    };
  }, [enabled, open, dockId, measure]);

  // Last step only: react to settleGen, never to selectedId taps.
  useEffect(() => {
    if (!enabled || open || !settleGen) return;
    const targetId = selectedIdRef.current;
    if (!targetId) return;

    if (dockIdRef.current === targetId) {
      const next = measure(targetId);
      if (next) setPos(next);
      return;
    }

    // Content is done — start the chevron move immediately (no extra idle delay).
    setPhase('out');
    let inTimer: ReturnType<typeof setTimeout> | null = null;
    const fadeTimer = setTimeout(() => {
      const next = measure(targetId);
      if (next) setPos(next);
      setDockId(targetId);
      setPhase('in');
      inTimer = setTimeout(() => setPhase('idle'), 280);
    }, 220);

    return () => {
      clearTimeout(fadeTimer);
      if (inTimer != null) clearTimeout(inTimer);
    };
  }, [settleGen, enabled, open, measure]);

  // Reset dock when leaving mobile / emptying selection.
  useEffect(() => {
    if (enabled && selectedId) return;
    setDockId(null);
    setPos(null);
    setPhase('idle');
  }, [enabled, selectedId]);

  if (!enabled || open || !pos) {
    return { style: undefined, phaseClass: '' };
  }

  const phaseClass =
    phase === 'out'
      ? 'upnext-detail-fab--fade-out'
      : phase === 'in'
        ? 'upnext-detail-fab--fade-in'
        : '';

  return {
    style: {
      top: pos.top,
      right: pos.right,
      transform: 'translateY(-50%)',
    },
    phaseClass,
  };
}
