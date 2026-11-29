import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { callFunction } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { PLATFORM_LABELS, type ConnectedAccount, type Platform } from '../../lib/types';
import { FacebookIcon } from '../auth/LoginPage';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { runEmbeddedSignup } from './embeddedSignup';

const CALLBACK_ERRORS: Record<string, string> = {
  cancelled: 'The Meta dialog was cancelled. Nothing was connected.',
  no_pages: 'No Facebook Pages were shared. Choose at least one Page in the Meta dialog.',
  no_instagram_accounts: 'None of the shared Pages has an Instagram professional account linked to it.',
  invalid_state: 'That connection request expired or was already used. Start again.',
  forbidden: 'Only workspace admins can connect channels.',
  meta_auth: 'Meta rejected the authorization. Try connecting again.',
  meta_rejected: 'Meta rejected the request. Check the app permissions and try again.',
  meta_rate_limit: 'Meta is rate limiting requests. Wait a minute and try again.',
};

export function useAccounts(workspaceId: string) {
  return useQuery({
    queryKey: ['accounts', workspaceId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('connected_accounts')
        .select('*')
        .eq('workspace_id', workspaceId)
        .order('connected_at', { ascending: false });
      if (error) throw error;
      return data as ConnectedAccount[];
    },
  });
}

export function ChannelsPage() {
  const { workspaceId, can } = useWorkspace();
  const queryClient = useQueryClient();
  const accounts = useAccounts(workspaceId);
  const [params, setParams] = useSearchParams();
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(() => {
    const code = params.get('error');
    if (code) return { kind: 'error', text: CALLBACK_ERRORS[code] ?? `Connection failed (${code}). Try again.` };
    if (params.get('connected')) return { kind: 'info', text: `Connected ${params.get('connected')} account(s).` };
    return null;
  });
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['accounts', workspaceId] });
  const clearParams = () => params.size && setParams({}, { replace: true });

  async function run(key: string, action: () => Promise<string | void>) {
    setBusy(key);
    setMessage(null);
    clearParams();
    try {
      const text = await action();
      if (text) setMessage({ kind: 'info', text });
      await refresh();
    } catch (error) {
      setMessage({ kind: 'error', text: error instanceof Error ? error.message : 'Something went wrong.' });
    } finally {
      setBusy(null);
    }
  }

  const connectOAuth = (platform: 'facebook' | 'instagram') =>
    run(platform, async () => {
      const { authorizeUrl } = await callFunction<{ authorizeUrl: string }>('channel-oauth-start', { workspaceId, platform });
      window.location.assign(authorizeUrl);
    });

  const connectWhatsApp = () =>
    run('whatsapp', async () => {
      const start = await callFunction<{ state: string; appId: string; configId: string; graphVersion: string }>(
        'channel-oauth-start',
        { workspaceId, platform: 'whatsapp' },
      );
      const signup = await runEmbeddedSignup(start);
      const result = await callFunction<{ displayName: string }>('whatsapp-connect', {
        action: 'embedded_signup',
        workspaceId,
        state: start.state,
        ...signup,
      });
      return `Connected WhatsApp number ${result.displayName}.`;
    });

  const connectSandbox = () =>
    run('sandbox', async () => {
      const result = await callFunction<{ displayName: string }>('whatsapp-connect', { action: 'sandbox', workspaceId });
      return `Connected Meta sandbox test number ${result.displayName}.`;
    });

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Channels</h1>
          <p className="muted small">
            Business channel authorization. This is separate from your OmniConnect sign-in: it gives this workspace access to
            the Pages, Instagram accounts and WhatsApp numbers you choose. Tokens are stored encrypted on the server and never
            reach the browser.
          </p>
        </div>
      </header>

      {message && (
        <p className={`alert ${message.kind === 'error' ? 'alert-error' : 'alert-info'}`} role={message.kind === 'error' ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}

      {can.manageChannels ? (
        <section className="connect-grid" aria-label="Connect a channel">
          <ConnectCard
            platform="facebook"
            title="Facebook Pages & Messenger"
            description="Page comments and Messenger conversations."
            button={<><FacebookIcon /> Connect with Facebook</>}
            busy={busy === 'facebook'}
            onClick={() => connectOAuth('facebook')}
          />
          <ConnectCard
            platform="instagram"
            title="Instagram Professional"
            description="Comments and Direct messages for Instagram accounts linked to your Pages."
            button={<><InstagramIcon /> Connect with Instagram</>}
            busy={busy === 'instagram'}
            onClick={() => connectOAuth('instagram')}
          />
          <ConnectCard
            platform="whatsapp"
            title="WhatsApp Business Cloud API"
            description="Meta Embedded Signup: pick or create a WhatsApp Business Account and number."
            button={<><WhatsAppIcon /> Connect WhatsApp via Meta</>}
            busy={busy === 'whatsapp'}
            onClick={connectWhatsApp}
            footer={
              <div className="sandbox">
                <span className="badge badge-warn">Sandbox fallback</span>
                <p className="tiny muted">
                  Full Embedded Signup needs Meta Business verification and Tech Provider status. For testing, connect the Meta
                  test number configured on the server.
                </p>
                <button className="btn btn-secondary btn-small" disabled={busy !== null} onClick={connectSandbox}>
                  {busy === 'sandbox' ? 'Connecting…' : 'Use Meta sandbox test number'}
                </button>
              </div>
            }
          />
        </section>
      ) : (
        <p className="alert alert-info">Only workspace admins can connect or disconnect channels.</p>
      )}

      <section>
        <h2>Connected accounts</h2>
        {accounts.isLoading && <p className="muted">Loading…</p>}
        {accounts.data?.length === 0 && <p className="muted">No channels connected yet.</p>}
        <ul className="account-list">
          {accounts.data?.map((account) => (
            <AccountRow key={account.id} account={account} busy={busy} run={run} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function AccountRow({
  account,
  busy,
  run,
}: {
  account: ConnectedAccount;
  busy: string | null;
  run: (key: string, action: () => Promise<string | void>) => Promise<void>;
}) {
  const { workspaceId, can } = useWorkspace();
  const disconnect = useMutation({
    mutationFn: () => callFunction('channel-connect', { action: 'disconnect', workspaceId, accountId: account.id }),
  });

  const needsRegistration =
    account.platform === 'whatsapp' && account.connection_mode === 'embedded_signup' && account.metadata.registered !== true;

  const register = () =>
    run(`register-${account.id}`, async () => {
      await callFunction('whatsapp-connect', { action: 'register', workspaceId, accountId: account.id });
      return `${account.display_name} is registered and can now send and receive messages.`;
    });

  const sync = () =>
    run(`sync-${account.id}`, async () => {
      const result = await callFunction<{ supported: boolean; fetched?: number; inserted?: number; message?: string }>(
        'channel-sync',
        { workspaceId, accountId: account.id },
      );
      return result.supported ? `Synced ${account.display_name}: ${result.inserted} new of ${result.fetched} fetched.` : result.message;
    });

  return (
    <li className="account-row">
      <PlatformIcon platform={account.platform} />
      <div className="grow">
        <div className="row gap">
          <strong>{account.display_name}</strong>
          {account.connection_mode === 'sandbox' && <span className="badge badge-warn">Sandbox</span>}
          <span className={`badge ${account.status === 'connected' ? 'badge-ok' : 'badge-error'}`}>
            {account.status === 'reauth_required' ? 'Reconnect required' : account.status}
          </span>
          {account.metadata.webhook_subscribed === false && <span className="badge badge-warn">Webhook not subscribed</span>}
          {needsRegistration && <span className="badge badge-warn">Not registered on Cloud API</span>}
        </div>
        <div className="tiny muted">
          {PLATFORM_LABELS[account.platform]} · ID {account.external_id}
          {account.granted_scopes.length > 0 && <> · {account.granted_scopes.length} permissions granted</>}
        </div>
      </div>
      {account.status === 'connected' && (
        <div className="row gap">
          {can.manageChannels && needsRegistration && (
            <button className="btn btn-primary btn-small" disabled={busy !== null} onClick={register}>
              {busy === `register-${account.id}` ? 'Registering…' : 'Register number'}
            </button>
          )}
          {can.sync && account.platform !== 'whatsapp' && (
            <button className="btn btn-secondary btn-small" disabled={busy !== null} onClick={sync}>
              {busy === `sync-${account.id}` ? 'Syncing…' : 'Sync now'}
            </button>
          )}
          {can.manageChannels && (
            <button
              className="btn btn-danger btn-small"
              disabled={busy !== null}
              onClick={() => {
                if (window.confirm(`Disconnect ${account.display_name}? Its stored access token will be deleted.`)) {
                  run(`disconnect-${account.id}`, async () => {
                    await disconnect.mutateAsync();
                    return `${account.display_name} disconnected.`;
                  });
                }
              }}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function ConnectCard(props: {
  platform: Platform;
  title: string;
  description: string;
  button: ReactNode;
  busy: boolean;
  onClick: () => void;
  footer?: ReactNode;
}) {
  return (
    <article className={`connect-card connect-${props.platform}`}>
      <h3>{props.title}</h3>
      <p className="small muted">{props.description}</p>
      <button className={`btn btn-block btn-${props.platform}`} disabled={props.busy} onClick={props.onClick}>
        {props.busy ? 'Opening Meta…' : props.button}
      </button>
      {props.footer}
    </article>
  );
}

export function PlatformIcon({ platform }: { platform: Platform }) {
  if (platform === 'facebook') return <span className="platform-icon facebook"><FacebookIcon /></span>;
  if (platform === 'instagram') return <span className="platform-icon instagram"><InstagramIcon /></span>;
  return <span className="platform-icon whatsapp"><WhatsAppIcon /></span>;
}

function InstagramIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

function WhatsAppIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-2 1-2.3.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.1.1.6-.1 1.2z" />
    </svg>
  );
}

