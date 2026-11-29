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
      <main className="page-center">
        <div className="card narrow">
          <h1>Sign-in did not complete</h1>
          <p className="muted">{error ?? 'The sign-in link expired or was cancelled.'}</p>
          <Link className="btn btn-primary" to="/login">Back to sign in</Link>
        </div>
      </main>
    );
  }
  return <div className="page-center muted">Signing you in…</div>;
}
