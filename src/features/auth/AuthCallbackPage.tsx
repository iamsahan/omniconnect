import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from './AuthProvider';

// Supabase finishes the PKCE exchange on load (detectSessionInUrl); we just wait for the session.
export function AuthCallbackPage() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [timedOut, setTimedOut] = useState(false);
  const error = new URLSearchParams(window.location.search).get('error_description');

  useEffect(() => {
    if (session) navigate('/', { replace: true });
    const timer = window.setTimeout(() => setTimedOut(true), 8000);
    return () => window.clearTimeout(timer);
  }, [session, navigate]);

  if (error || (timedOut && !loading && !session)) {
    return (
      <main className="auth">
        <div className="auth-card card">
          <div className="card-body stack">
            <h1>Sign-in did not complete</h1>
            <p className="muted">{error ?? 'The sign-in link expired or was cancelled.'}</p>
            <Link className="btn btn-primary mt-16" to="/login">Back to sign in</Link>
          </div>
        </div>
      </main>
    );
  }
  return <div className="full-center muted">Signing you in…</div>;
}
