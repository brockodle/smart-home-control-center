import { KIOSK_MQ } from './useMediaQuery';

/** Touch kiosk: no cursor, no right-click / long-press context menus. */
export function installKioskInputLock(): () => void {
  const mq = window.matchMedia(KIOSK_MQ);

  const syncClass = () => {
    document.documentElement.classList.toggle('kiosk-input-lock', mq.matches);
  };

  const onContextMenu = (e: Event) => {
    if (!mq.matches) return;
    e.preventDefault();
    e.stopPropagation();
  };

  // Some Chromium builds open a context menu on long-press auxclick / button 2.
  const onPointerUp = (e: PointerEvent) => {
    if (!mq.matches) return;
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onAuxClick = (e: MouseEvent) => {
    if (!mq.matches) return;
    if (e.button === 2) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  syncClass();
  mq.addEventListener('change', syncClass);
  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('auxclick', onAuxClick, true);

  return () => {
    mq.removeEventListener('change', syncClass);
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('auxclick', onAuxClick, true);
    document.documentElement.classList.remove('kiosk-input-lock');
  };
}
