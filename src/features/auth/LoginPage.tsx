import { useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { z } from 'zod';
import { FacebookIcon } from '../../components/Brand';
import { Icon, LogoMark } from '../../components/Icon';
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

  const switchMode = () => {
    setMode(mode === 'sign_in' ? 'sign_up' : 'sign_in');
    setError(null);
    setNotice(null);
  };

  return (
    <main className="auth">
      <div className="auth-card">
        <div className="card">
          <div className="card-body">
            <span className="brand"><LogoMark size={26} /> OmniConnect</span>
            <div className="auth-head">
              <h1>{mode === 'sign_in' ? 'Sign in' : 'Create your account'}</h1>
              <p className="muted small">One inbox for Facebook, Instagram and WhatsApp.</p>
            </div>

            <button type="button" className="btn btn-facebook btn-lg btn-block" onClick={continueWithFacebook}>
              <FacebookIcon /> Continue with Facebook
            </button>

            <div className="divider">or with email</div>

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
              {error && (
                <div className="notice notice-error" role="alert" style={{ marginBottom: 14 }}>
                  <Icon name="alert" size={15} /> {error}
                </div>
              )}
              {notice && (
                <div className="notice notice-info" role="status" style={{ marginBottom: 14 }}>
                  {notice}
                </div>
              )}
              <button className="btn btn-primary btn-lg btn-block" disabled={busy}>
                {busy ? 'Please wait…' : mode === 'sign_in' ? 'Sign in' : 'Create account'}
              </button>
            </form>

            <p className="auth-foot">
              {mode === 'sign_in' ? 'New to OmniConnect? ' : 'Already have an account? '}
              <button type="button" className="link-button" onClick={switchMode}>
                {mode === 'sign_in' ? 'Create an account' : 'Sign in'}
              </button>
            </p>
          </div>
        </div>
        <p className="tiny muted center mt-16">
          Signing in identifies you. Business Pages and numbers are connected separately inside a workspace.
        </p>
        <nav className="legal-links">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/data-deletion">Data deletion</Link>
        </nav>
      </div>
    </main>
  );
}
