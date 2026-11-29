import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { LogoMark } from '../components/Icon';
import { ThemeSwitch } from '../components/ThemeSwitch';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;

function PublicLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="public">
      <div className="row between">
        <Link to="/" className="brand"><LogoMark size={24} /> OmniConnect</Link>
        <ThemeSwitch />
      </div>
      <article className="prose">
        <h1>{title}</h1>
        {children}
      </article>
    </main>
  );
}

export function PrivacyPage() {
  return (
    <PublicLayout title="Privacy Policy">
      <p className="muted small">Last updated 29 November 2026.</p>
      <h2>What we collect</h2>
      <p>
        Your account email and name; the Facebook Pages, Instagram professional accounts and WhatsApp Business numbers an admin
        chooses to connect; and the comments and messages customers send to those accounts.
      </p>
      <h2>How we use it</h2>
      <p>Only to show conversations to your workspace team and send the replies they write. We do not sell or share data.</p>
      <h2>How we protect it</h2>
      <p>
        Access tokens are encrypted and readable only by our server functions. Database row-level security limits each user to
        their own workspace and role.
      </p>
      <h2>Retention and deletion</h2>
      <p>
        Disconnecting a channel deletes its token immediately. To delete your account and data, remove the app in your Facebook
        settings or see <Link to="/data-deletion">Data deletion</Link>.
      </p>
    </PublicLayout>
  );
}

export function TermsPage() {
  return (
    <PublicLayout title="Terms of Service">
      <p>
        OmniConnect is a technical assessment prototype provided as-is for evaluation. Use it only with accounts you own or are
        authorized to manage, and follow Meta's Platform Terms and WhatsApp Business policies.
      </p>
    </PublicLayout>
  );
}

export function DataDeletionPage() {
  const [params] = useSearchParams();
  const code = params.get('code');
  const status = useQuery({
    queryKey: ['deletion', code],
    enabled: Boolean(code),
    retry: false,
    queryFn: async () => {
      const response = await fetch(`${SUPABASE_URL}/functions/v1/meta-data-deletion?code=${encodeURIComponent(code!)}`);
      if (!response.ok) throw new Error('No deletion request found for this code.');
      return (await response.json()) as { status: string; requested_at: string; completed_at: string | null };
    },
  });

  return (
    <PublicLayout title="Data deletion">
      {code ? (
        <>
          <p>Confirmation code: <code>{code}</code></p>
          {status.isLoading && <p className="muted">Checking…</p>}
          {status.error && <div className="notice notice-error mt-16">{status.error.message}</div>}
          {status.data && (
            <p className="notice notice-info mt-16">
              Status: <strong>{status.data.status}</strong>
              {status.data.completed_at ? ` on ${new Date(status.data.completed_at).toLocaleString()}` : ''}.
            </p>
          )}
        </>
      ) : (
        <>
          <p>To delete your OmniConnect data:</p>
          <ol>
            <li>Open Facebook Settings, then Apps and Websites.</li>
            <li>Remove OmniConnect and choose to send a deletion request.</li>
            <li>We delete your account and memberships and give you a confirmation code to check here.</li>
          </ol>
          <p>Workspace admins can also disconnect any channel at any time, which deletes its stored token immediately.</p>
        </>
      )}
    </PublicLayout>
  );
}

export function ConnectErrorPage() {
  const [params] = useSearchParams();
  return (
    <PublicLayout title="Connection not completed">
      <p>The channel connection could not be finished ({params.get('error') ?? 'unknown error'}). Go back and start again.</p>
      <p className="mt-16"><Link to="/" className="btn btn-primary">Back to OmniConnect</Link></p>
    </PublicLayout>
  );
}

export function NotFoundPage() {
  return (
    <PublicLayout title="Page not found">
      <p className="muted">The page you were looking for does not exist.</p>
      <p className="mt-16"><Link to="/" className="btn btn-primary">Go home</Link></p>
    </PublicLayout>
  );
}
