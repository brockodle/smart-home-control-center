import type { PosterTheme } from './posterTheme';
import { themeToCssVars } from './posterTheme';

/** Shell poster chrome tokens written on <html> (no menu/text remaps). */
export const THEME_VAR_KEYS = [
  '--theme-bg',
  '--theme-accent',
  '--theme-accent-deep',
  '--accent',
  '--accent-lite',
  '--accent-deep',
  '--bg-dark',
  '--bg-base-top',
  '--bg-base-mid',
  '--bg-base-bot',
  '--on-accent',
] as const;

/**
 * Snap shell poster vars in one frame with transitions suppressed.
 * Returns a cancel function (clears the delayed theme-switching removal).
 */
export function applyThemeVarsCascaded(
  root: HTMLElement,
  theme: PosterTheme | null,
  _opts?: { gapMs?: number }
): () => void {
  let cancelled = false;
  let rafOuter = 0;
  let rafInner = 0;

  const endSwitching = () => {
    root.classList.remove('theme-switching');
  };

  if (!theme) {
    root.classList.add('theme-switching');
    clearThemeVars(root);
    rafOuter = requestAnimationFrame(() => {
      rafInner = requestAnimationFrame(() => {
        if (!cancelled) endSwitching();
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafOuter);
      cancelAnimationFrame(rafInner);
      endSwitching();
    };
  }

  const vars = themeToCssVars(theme);
  root.classList.add('theme-switching');
  root.classList.add('theme-content');
  for (const key of THEME_VAR_KEYS) {
    const value = vars[key];
    if (value != null) root.style.setProperty(key, value);
  }

  // Drop the suppress flag after paint so we never animate the remap itself.
  rafOuter = requestAnimationFrame(() => {
    rafInner = requestAnimationFrame(() => {
      if (!cancelled) endSwitching();
    });
  });

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafOuter);
    cancelAnimationFrame(rafInner);
    endSwitching();
  };
}

export function clearThemeVars(root: HTMLElement) {
  root.classList.remove('theme-content');
  for (const key of THEME_VAR_KEYS) root.style.removeProperty(key);
  // Legacy text tokens from older builds — ensure they don't linger.
  for (const key of [
    '--theme-header',
    '--theme-subhead',
    '--theme-text',
    '--theme-btn-text',
    '--text-primary',
    '--text-secondary',
    '--text-muted',
    '--btn-idle-text',
  ] as const) {
    root.style.removeProperty(key);
  }
}
