import './index.css';
import React, { lazy, Suspense, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { getAppBase } from './lib/appBase';
import { AuthProvider } from './lib/auth';
import { installFirefoxAndroidClass } from './lib/firefoxAndroid';
import { installKioskInputLock } from './lib/kioskInput';
import { OskProvider, useOsk } from './lib/osk';

/**
 * Production HTML preloads entry CSS (non-blocking). Promote to stylesheet here
 * so we never need inline onload= (CSP script-src-attr 'none').
 */
function applyPreloadedStylesheets() {
  document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="style"]').forEach((link) => {
    link.rel = 'stylesheet';
  });
}
applyPreloadedStylesheets();

const OnScreenKeyboard = lazy(() => import('./components/OnScreenKeyboard'));

/** Load OSK only when the in-app keyboard is actually opened (not on idle warm). */
function DeferredOnScreenKeyboard() {
  const { enabled, visible } = useOsk();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setReady(false);
      return;
    }
    // Fetch the chunk on first open — avoids unused JS on hub/login for
    // desktop (enabled=false) and for kiosk until the keyboard is needed.
    if (visible) setReady(true);
  }, [enabled, visible]);

  if (!enabled || !ready) return null;
  return (
    <Suspense fallback={null}>
      <OnScreenKeyboard />
    </Suspense>
  );
}

installKioskInputLock();
installFirefoxAndroidClass();

const routerBasename = getAppBase() || undefined;

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter basename={routerBasename}>
      <AuthProvider>
        <OskProvider>
          <App />
          <DeferredOnScreenKeyboard />
        </OskProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
);
