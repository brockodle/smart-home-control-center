import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import KeyboardIcon from './components/KeyboardIcon';
import Loader from './components/Loader';
import { useAuth } from './lib/auth';
import { useOsk } from './lib/osk';
import { ShellThemeProvider } from './lib/shellTheme';
import { EnsureTrailingSlash, appPath, pathsEqual } from './lib/trailingSlash';

const LoginPage = lazy(() => import('./pages/LoginPage'));
/** Heavy shell (Now Playing, nav, route table) — not on the login critical path. */
const AuthenticatedApp = lazy(() => import('./AuthenticatedApp'));

function RouteFallback() {
  return (
    <div className="app-route-fallback" role="status" aria-live="polite">
      <Loader />
    </div>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) {
    return (
      <div className="login">
        <p className="login__subtitle">Checking session…</p>
      </div>
    );
  }
  if (!user) {
    return <Navigate to={appPath('/login')} replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}

function OskFab({ className = '' }: { className?: string }) {
  const { visible, toggle, showKeyboard } = useOsk();
  if (!showKeyboard) return null;
  return (
    <button
      type="button"
      className={`osk-fab${visible ? ' osk-fab--open' : ''}${className ? ` ${className}` : ''}`}
      aria-label={visible ? 'Hide keyboard' : 'Show keyboard'}
      aria-pressed={visible}
      onClick={() => toggle()}
    >
      <KeyboardIcon size={28} />
    </button>
  );
}

export default function App() {
  const location = useLocation();

  return (
    <>
      <EnsureTrailingSlash />
      {pathsEqual(location.pathname, '/login') ? (
        <ShellThemeProvider section="hub">
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/login/" element={<LoginPage />} />
            </Routes>
          </Suspense>
          <OskFab className="osk-fab--login" />
        </ShellThemeProvider>
      ) : (
        <RequireAuth>
          <Suspense fallback={<RouteFallback />}>
            <AuthenticatedApp />
          </Suspense>
        </RequireAuth>
      )}
    </>
  );
}
