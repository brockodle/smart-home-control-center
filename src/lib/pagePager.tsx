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

export type PagePagerState = {
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  /** Optional range text for accessibility / title. */
  label?: string;
};

type PagePagerApi = {
  pager: PagePagerState | null;
  setPager: (next: PagePagerState | null) => void;
};

const PagePagerContext = createContext<PagePagerApi | null>(null);

export function PagePagerProvider({ children }: { children: ReactNode }) {
  const [pager, setPager] = useState<PagePagerState | null>(null);
  const value = useMemo(() => ({ pager, setPager }), [pager]);
  return <PagePagerContext.Provider value={value}>{children}</PagePagerContext.Provider>;
}

function usePagePagerApi(): PagePagerApi {
  const ctx = useContext(PagePagerContext);
  if (!ctx) throw new Error('usePagePager must be used within PagePagerProvider');
  return ctx;
}

/** Current page pager controls (null when the active view is not paginated). */
export function usePagePager(): PagePagerState | null {
  return usePagePagerApi().pager;
}

/**
 * Register Prev/Next for the shell drawer fab row. Clears on unmount or when inactive.
 */
export function useRegisterPagePager(opts: {
  active: boolean;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  label?: string;
}) {
  const { setPager } = usePagePagerApi();
  const onPrevRef = useRef(opts.onPrev);
  const onNextRef = useRef(opts.onNext);
  onPrevRef.current = opts.onPrev;
  onNextRef.current = opts.onNext;

  const onPrev = useCallback(() => onPrevRef.current(), []);
  const onNext = useCallback(() => onNextRef.current(), []);

  useEffect(() => {
    if (!opts.active) {
      setPager(null);
      return;
    }
    setPager({
      canPrev: opts.canPrev,
      canNext: opts.canNext,
      label: opts.label,
      onPrev,
      onNext,
    });
    return () => setPager(null);
  }, [opts.active, opts.canPrev, opts.canNext, opts.label, onPrev, onNext, setPager]);
}
