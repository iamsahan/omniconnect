import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { z } from 'zod';
import { supabase } from '../../lib/supabase';
import { useAuth } from './AuthProvider';

const credentialsSchema = z.object({
  email: z.email('Enter a valid email address.'),
  password: z.string().min(8, 'Passwords must be at least 8 characters.'),
  fullName: z.string().max(80).optional(),
});

type Mode = 'sign_in' | 'sign_up';

export function LoginPage() {
  const { session } = useAuth();
  const location = useLocation();
  const [mode, setMode] = useState<Mode>('sign_in');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to={(location.state as { from?: string } | null)?.from ?? '/'} replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const form = new FormData(event.currentTarget);
    const parsed = credentialsSchema.safeParse({
      email: form.get('email'),
      password: form.get('password'),
      fullName: form.get('fullName') || undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check your details.');
      return;
    }

    setBusy(true);
    const { email, password, fullName } = parsed.data;
    const result =
      mode === 'sign_in'
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({
            email,
            password,
            options: { data: { full_name: fullName ?? '' }, emailRedirectTo: `${window.location.origin}/auth/callback` },
          });
    setBusy(false);

    if (result.error) setError(result.error.message);
    else if (mode === 'sign_up' && !result.data.session) setNotice('Check your inbox to confirm your email, then sign in.');
  }

  async function continueWithFacebook() {
    setError(null);
    // App sign-in only (email scope). Business Pages are authorized separately on the Channels page.
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider: 'facebook',
      options: { scopes: 'email', redirectTo: `${window.location.origin}/auth/callback` },
    });
    if (oauthError) setError(oauthError.message);
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="brand">OmniConnect</div>
        <h1 id="auth-title">{mode === 'sign_in' ? 'Sign in to your workspace' : 'Create your account'}</h1>
        <p className="muted small">This signs you in to OmniConnect. You will connect business Pages and numbers later, inside a workspace.</p>

        <button type="button" className="btn btn-facebook btn-block" onClick={continueWithFacebook}>
          <FacebookIcon /> Continue with Facebook
        </button>

        <div className="divider"><span>or use email</span></div>

        <form onSubmit={submit} noValidate>
          {mode === 'sign_up' && (
            <label className="field">
              <span>Full name</span>
              <input name="fullName" autoComplete="name" />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input name="email" type="email" autoComplete="email" required />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              name="password"
              type="password"
              autoComplete={mode === 'sign_in' ? 'current-password' : 'new-password'}
              minLength={8}
              required
            />
          </label>
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          {notice && <p className="alert alert-info" role="status">{notice}</p>}
          <button className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'sign_in' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <p className="small center">
          {mode === 'sign_in' ? 'New here? ' : 'Already have an account? '}
          <button type="button" className="link" onClick={() => setMode(mode === 'sign_in' ? 'sign_up' : 'sign_in')}>
            {mode === 'sign_in' ? 'Create an account' : 'Sign in'}
          </button>
        </p>
        <p className="tiny center muted">
          <Link to="/privacy">Privacy</Link> · <Link to="/terms">Terms</Link> · <Link to="/data-deletion">Data deletion</Link>
        </p>
      </section>
    </main>
  );
}

export function FacebookIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M24 12a12 12 0 1 0-13.9 11.9v-8.4h-3V12h3V9.4c0-3 1.8-4.7 4.5-4.7 1.3 0 2.7.2 2.7.2v3h-1.5c-1.5 0-2 .9-2 1.9V12h3.4l-.5 3.5h-2.9v8.4A12 12 0 0 0 24 12z" />
    </svg>
  );
}
