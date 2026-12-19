/** Firefox on Android (Fenix / Firefox Preview) — Pixel and other Gecko mobile UAs. */
export function isFirefoxAndroid(ua: string = typeof navigator !== 'undefined' ? navigator.userAgent : ''): boolean {
  return /Android/i.test(ua) && /Firefox|Fennec/i.test(ua);
}

/** Tag <html> so width/overscroll mitigations can stay Firefox-Android-only. */
export function installFirefoxAndroidClass(): () => void {
  const root = document.documentElement;
  const apply = () => {
    root.classList.toggle('ua-firefox-android', isFirefoxAndroid());
  };
  apply();
  return () => {
    root.classList.remove('ua-firefox-android');
  };
}
