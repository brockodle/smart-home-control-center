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
import { applyThemeVarsCascaded } from './applyThemeVars';
import type { PosterTheme } from './posterTheme';

export type AppSection = 'hub' | 'smart' | 'photos' | 'media' | 'settings' | 'now-playing';

type ShellThemeApi = {
  contentTheme: PosterTheme | null;
  setContentTheme: (theme: PosterTheme | null) => void;
};

const ShellThemeContext = createContext<ShellThemeApi>({
  contentTheme: null,
  setContentTheme: () => undefined,
});

export function sectionFromPath(pathname: string): AppSection {
  if (pathname.startsWith('/smart')) return 'smart';
  if (pathname.startsWith('/photos')) return 'photos';
  if (pathname.startsWith('/media')) return 'media';
  if (pathname.startsWith('/settings')) return 'settings';
  if (pathname.startsWith('/network')) return 'settings';
  if (pathname.startsWith('/health')) return 'settings';
  if (pathname.startsWith('/now-playing')) return 'now-playing';
  return 'hub';
}

export function ShellThemeProvider({
  section,
  children,
}: {
  section: AppSection;
  children: ReactNode;
}) {
  const [contentTheme, setContentThemeState] = useState<PosterTheme | null>(null);
  const cancelApplyRef = useRef<(() => void) | null>(null);

  const setContentTheme = useCallback((theme: PosterTheme | null) => {
    setContentThemeState(theme);
  }, []);

  useEffect(() => {
    // Leaving a section always drops poster chrome theming.
    setContentThemeState(null);
  }, [section]);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.section = section;
    return () => {
      delete root.dataset.section;
    };
  }, [section]);

  useEffect(() => {
    const root = document.documentElement;
    cancelApplyRef.current?.();
    cancelApplyRef.current = null;

    // Snap under theme-switching (apply or clear) — no animated @property chase.
    cancelApplyRef.current = applyThemeVarsCascaded(root, contentTheme);
    return () => {
      cancelApplyRef.current?.();
      cancelApplyRef.current = null;
    };
  }, [contentTheme]);

  const value = useMemo(
    () => ({ contentTheme, setContentTheme }),
    [contentTheme, setContentTheme]
  );

  return <ShellThemeContext.Provider value={value}>{children}</ShellThemeContext.Provider>;
}

export function useShellTheme() {
  return useContext(ShellThemeContext);
}
