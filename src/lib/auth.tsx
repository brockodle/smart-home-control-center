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
import { withAppBase } from './appBase';
import { api, ApiError, APP_RECONNECT_EVENT, dispatchAppReconnect, isNetworkError } from './api';

export type AuthUser = {
  id: number | string;
  username: string;
};

type AuthState = {
  user: AuthUser | null;
  loading: boolean;
  /** True while a prior session is kept during a transient network failure. */
  reconnecting: boolean;
  login: (username: string, code: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);
  const userRef = useRef<AuthUser | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backoffRef = useRef(1500);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const scheduleRetry = useCallback(
    (fn: () => void) => {
      clearRetry();
      const delay = backoffRef.current;
      backoffRef.current = Math.min(delay * 1.6, 15000);
      retryTimerRef.current = setTimeout(fn, delay);
    },
    [clearRetry]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await api<{ user: AuthUser }>('/api/auth/me');
      setUser(data.user);
      setReconnecting(false);
      backoffRef.current = 1500;
      clearRetry();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUser(null);
        setReconnecting(false);
        clearRetry();
        return;
      }
      // Network / 5xx: keep prior session; retry until recovered.
      if (userRef.current) {
        setReconnecting(true);
        scheduleRetry(() => {
          void refresh();
        });
      } else {
        setUser(null);
      }
      if (!(err instanceof ApiError && err.status === 401)) {
        console.warn('auth refresh failed', err);
      }
    } finally {
      setLoading(false);
    }
  }, [clearRetry, scheduleRetry]);

  useEffect(() => {
    void refresh();
    return () => clearRetry();
  }, [refresh, clearRetry]);

  useEffect(() => {
    const onUnauthorized = () => {
      setUser(null);
      setReconnecting(false);
      clearRetry();
      const loginPath = withAppBase('/login/');
      if (
        window.location.pathname !== loginPath &&
        !window.location.pathname.endsWith('/login') &&
        !window.location.pathname.endsWith('/login/')
      ) {
        window.location.assign(loginPath);
      }
    };
    window.addEventListener('auth:unauthorized', onUnauthorized);
    return () => window.removeEventListener('auth:unauthorized', onUnauthorized);
  }, [clearRetry]);

  useEffect(() => {
    const softRecover = () => {
      backoffRef.current = 1500;
      void refresh().then(() => {
        if (userRef.current) dispatchAppReconnect();
      });
    };
    const onOnline = () => softRecover();
    const onVisible = () => {
      if (document.visibilityState === 'visible') softRecover();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const login = useCallback(async (username: string, code: string) => {
    const data = await api<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, code }),
    });
    setUser(data.user);
    setReconnecting(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
      setReconnecting(false);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, reconnecting, login, logout, refresh }),
    [user, loading, reconnecting, login, logout, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

/** Subscribe to shell reconnect events (after network recovery). */
export function useAppReconnect(onReconnect: () => void): void {
  const cb = useRef(onReconnect);
  cb.current = onReconnect;
  useEffect(() => {
    const handler = () => cb.current();
    window.addEventListener(APP_RECONNECT_EVENT, handler);
    return () => window.removeEventListener(APP_RECONNECT_EVENT, handler);
  }, []);
}

export { isNetworkError };
