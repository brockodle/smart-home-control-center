import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  /** Show jump buttons even when content fits (default: only when overflowing). */
  alwaysShowJumps?: boolean;
  /** Hide ▲/▼ entirely (e.g. mobile touch scroll). */
  disableJumps?: boolean;
};

/** Ignore sub-pixel / padding noise when deciding whether jumps are needed. */
const OVERFLOW_PX = 2;
/** Don’t commit jumps until enter animations / first layout have had time. */
const MIN_SETTLE_MS = 400;
/** Require a quiet stretch (no size/content churn) before revealing jumps. */
const QUIET_MS = 160;

/** Vertical scroller with themed ▲/▼ jump buttons instead of a native scrollbar. */
export default function ScrollJumpPane({
  children,
  className = '',
  style,
  alwaysShowJumps = false,
  disableJumps = false,
}: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const overflowsRef = useRef(false);
  const pendingRef = useRef(false);
  const [overflows, setOverflows] = useState(false);
  /** Gate: jumps stay hidden until layout + page enter have settled. */
  const [jumpsReady, setJumpsReady] = useState(false);

  const readOverflow = useCallback((): boolean | null => {
    const el = viewportRef.current;
    const root = rootRef.current;
    if (!el || !root) return null;
    // Compare content to the full pane height (not the shrunk viewport). That way
    // jump buttons never create a false overflow just by appearing.
    // Skip while the pane has no laid-out height — falling back to viewport height
    // causes show/hide jitter once jumps steal space from the viewport.
    const budget = root.clientHeight;
    if (budget <= 0) return null;
    return el.scrollHeight > budget + OVERFLOW_PX;
  }, []);

  useEffect(() => {
    const el = viewportRef.current;
    const root = rootRef.current;
    if (!el) return;

    setJumpsReady(false);
    setOverflows(false);
    overflowsRef.current = false;
    pendingRef.current = false;

    let raf = 0;
    let quietTimer = 0;
    let ready = false;
    const mountedAt = performance.now();

    const commit = () => {
      const next = alwaysShowJumps ? true : pendingRef.current;
      if (next !== overflowsRef.current) {
        overflowsRef.current = next;
        setOverflows(next);
      }
      if (!ready) {
        ready = true;
        setJumpsReady(true);
      }
    };

    const scheduleQuietCommit = () => {
      window.clearTimeout(quietTimer);
      const elapsed = performance.now() - mountedAt;
      const wait = Math.max(QUIET_MS, MIN_SETTLE_MS - elapsed);
      quietTimer = window.setTimeout(() => {
        const measured = readOverflow();
        if (measured != null) pendingRef.current = measured;
        // Still not laid out — try again shortly.
        if (measured == null && !alwaysShowJumps) {
          scheduleQuietCommit();
          return;
        }
        commit();
      }, wait);
    };

    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          const measured = readOverflow();
          if (measured != null) pendingRef.current = measured;
          if (!ready) {
            scheduleQuietCommit();
            return;
          }
          // After first reveal, debounce overflow flips so loading/images don’t flicker.
          window.clearTimeout(quietTimer);
          quietTimer = window.setTimeout(() => {
            const again = readOverflow();
            if (again != null) pendingRef.current = again;
            const next = alwaysShowJumps ? true : pendingRef.current;
            if (next !== overflowsRef.current) {
              overflowsRef.current = next;
              setOverflows(next);
            }
          }, QUIET_MS);
        });
      });
    };

    schedule();

    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    if (root) ro.observe(root);

    const mo = new MutationObserver(schedule);
    mo.observe(el, { childList: true, subtree: true, characterData: true });

    el.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('load', schedule);
    document.fonts?.ready?.then(schedule).catch(() => undefined);

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(quietTimer);
      ro.disconnect();
      mo.disconnect();
      el.removeEventListener('scroll', schedule);
      window.removeEventListener('load', schedule);
    };
  }, [alwaysShowJumps, readOverflow]);

  const scrollByPage = (dir: -1 | 1) => {
    const el = viewportRef.current;
    if (!el) return;
    const step = Math.max(80, Math.floor(el.clientHeight * 0.8));
    el.scrollBy({ top: dir * step, behavior: 'smooth' });
  };

  const showJumps = !disableJumps && jumpsReady && (alwaysShowJumps || overflows);

  return (
    <div
      ref={rootRef}
      className={`scroll-jump${className ? ` ${className}` : ''}${showJumps ? '' : ' scroll-jump--no-jumps'}${disableJumps ? ' scroll-jump--touch' : ''}`}
      style={style}
    >
      <div className="scroll-jump__viewport" ref={viewportRef}>
        {children}
      </div>
      {showJumps ? (
        <div className="scroll-jump__jumps">
          <button
            type="button"
            className="scroll-jump__btn"
            aria-label="Scroll up"
            onClick={() => scrollByPage(-1)}
          >
            ▲
          </button>
          <button
            type="button"
            className="scroll-jump__btn"
            aria-label="Scroll down"
            onClick={() => scrollByPage(1)}
          >
            ▼
          </button>
        </div>
      ) : null}
    </div>
  );
}
