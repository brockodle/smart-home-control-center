import { FormEvent, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import Button from '../components/Button';
import { useAuth } from '../lib/auth';
import { ApiError } from '../lib/api';

export default function LoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!loading && user) {
    return <Navigate to="/" replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(username.trim(), code.replace(/\s+/g, ''));
      navigate('/', { replace: true });
    } catch (err) {
      let message = 'Login failed';
      if (err instanceof ApiError) {
        if (err.status === 429) {
          message = 'Too many attempts. Wait a few minutes and try again.';
        } else if (err.status === 401 || err.message === 'invalid_credentials') {
          message = 'Code rejected — use the current 6-digit code from your authenticator.';
        } else if (
          err.status === 400
          || err.message === 'username and password required'
          || err.message === 'username and code required'
        ) {
          message = 'Enter your username and current 6-digit authenticator code.';
        } else if (err.status === 502 || err.status === 503) {
          message = 'Auth service unreachable. Check AUTH_API_URL / JWT_SECRET.';
        } else {
          message = err.message || message;
        }
      } else if (err instanceof Error) {
        message = err.message;
      }
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  const codeDigits = code.replace(/\D/g, '').slice(0, 6);

  return (
    <div className="login">
      <form className="login__card" onSubmit={onSubmit}>
        <h1 className="login__title">Smart Home Control Center</h1>
        <p className="login__subtitle">Sign in with your authenticator code</p>

        <label className="login__field">
          <span>Username</span>
          <input
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>

        <label className="login__field">
          <span>Authenticator code</span>
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            placeholder="6-digit code"
            value={codeDigits}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
          />
        </label>

        {error ? <p className="login__error" role="alert">{error}</p> : null}

        <Button
          type="submit"
          variant="gold"
          disabled={submitting || !username.trim() || codeDigits.length !== 6}
        >
          {submitting ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>
    </div>
  );
}
