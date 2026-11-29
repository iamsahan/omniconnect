import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { FacebookIcon, InstagramIcon, PlatformIcon, WhatsAppIcon } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import { callFunction } from '../../lib/api';
import { toastError } from '../../lib/errors';
import { toast } from '../../lib/toast';
import { supabase } from '../../lib/supabase';
import { PLATFORM_LABELS, type ConnectedAccount } from '../../lib/types';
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

type Run = (key: string, action: () => Promise<string | void>, successTitle?: string) => Promise<void>;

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
  const [busy, setBusy] = useState<string | null>(null);

  // Results of the Meta redirect flow arrive as query parameters; show them once, then clean the URL.
  useEffect(() => {
    const code = params.get('error');
    const connected = params.get('connected');
    if (code) toast.error('Channel not connected', CALLBACK_ERRORS[code] ?? `Meta returned "${code}". Start the connection again.`);
    else if (connected) toast.success('Channel connected', `${connected} account${connected === '1' ? '' : 's'} added. Recent messages are importing in the background.`);
    if (code || connected) setParams({}, { replace: true });
  }, [params, setParams]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['accounts', workspaceId] });

  const run: Run = async (key, action, successTitle) => {
    setBusy(key);
    try {
      const text = await action();
      if (text) toast.success(successTitle ?? 'Done', text);
      await refresh();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(null);
    }
  };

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
      return `${result.displayName} is ready to send and receive messages.`;
    }, 'WhatsApp connected');

  const connectSandbox = () =>
    run('sandbox', async () => {
      const result = await callFunction<{ displayName: string }>('whatsapp-connect', { action: 'sandbox', workspaceId });
      return `Meta test number ${result.displayName} is connected. Message it from a phone on its recipient list.`;
    }, 'Sandbox number connected');

  const connected = accounts.data?.filter((a) => a.status !== 'disconnected') ?? [];

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Channels</h1>
          <p>
            Connect the business accounts this workspace manages. This is separate from your sign-in, and access tokens are stored
            encrypted on the server.
          </p>
        </div>
      </header>

      <div className="stack-lg">
        <section>
          <div className="section-title">
            <h2>Connect a channel</h2>
            {!can.manageChannels && <span className="tiny muted">Only admins can connect channels</span>}
          </div>
          <div className="panel">
            <ConnectRow
              platform="facebook"
              title="Facebook Page"
              description="Page comments and Messenger conversations."
              action={
                <button className="btn btn-secondary" disabled={!can.manageChannels || busy !== null} onClick={() => connectOAuth('facebook')}>
                  <span className="brand-facebook"><FacebookIcon size={15} /></span>
                  {busy === 'facebook' ? 'Opening Meta…' : 'Connect with Facebook'}
                </button>
              }
            />
            <ConnectRow
              platform="instagram"
              title="Instagram Professional"
              description="Comments and Direct messages for accounts linked to your Pages."
              action={
                <button className="btn btn-secondary" disabled={!can.manageChannels || busy !== null} onClick={() => connectOAuth('instagram')}>
                  <span className="brand-instagram"><InstagramIcon size={15} /></span>
                  {busy === 'instagram' ? 'Opening Meta…' : 'Connect with Instagram'}
                </button>
              }
            />
            <ConnectRow
              platform="whatsapp"
              title="WhatsApp Business"
              description="Cloud API through Meta Embedded Signup: choose or create a business account and number."
              action={
                <button className="btn btn-secondary" disabled={!can.manageChannels || busy !== null} onClick={connectWhatsApp}>
                  <span className="brand-whatsapp"><WhatsAppIcon size={15} /></span>
                  {busy === 'whatsapp' ? 'Waiting for Meta…' : 'Connect WhatsApp via Meta'}
                </button>
              }
            />
            <div className="panel-row nested">
              <div className="grow stack">
                <div className="row">
                  <span className="badge badge-warn">Sandbox fallback</span>
                  <span className="small" style={{ fontWeight: 550 }}>Meta test number</span>
                </div>
                <p className="sandbox-note">
                  Embedded Signup needs a verified business and Tech Provider status. For testing, connect the Meta test number
                  configured on the server.
                </p>
              </div>
              <button className="btn btn-ghost btn-sm" disabled={!can.manageChannels || busy !== null} onClick={connectSandbox}>
                {busy === 'sandbox' ? 'Connecting…' : 'Use test number'}
              </button>
            </div>
          </div>
        </section>

        <section>
          <div className="section-title">
            <h2>Connected accounts</h2>
            <span className="tiny muted">{connected.length} active</span>
          </div>
          <div className="panel">
            {accounts.isLoading && <p className="empty">Loading…</p>}
            {accounts.data?.length === 0 && <p className="empty">No channels connected yet.</p>}
            {accounts.data?.map((account) => (
              <AccountRow key={account.id} account={account} busy={busy} run={run} />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function ConnectRow({ platform, title, description, action }: { platform: 'facebook' | 'instagram' | 'whatsapp'; title: string; description: string; action: ReactNode }) {
  return (
    <div className="panel-row channel-row">
      <PlatformIcon platform={platform} />
      <div className="grow min0">
        <h3>{title}</h3>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

function AccountRow({ account, busy, run }: { account: ConnectedAccount; busy: string | null; run: Run }) {
  const { workspaceId, can } = useWorkspace();
  const disconnect = useMutation({
    mutationFn: () => callFunction('channel-connect', { action: 'disconnect', workspaceId, accountId: account.id }),
    meta: { silent: true },
  });

  const needsRegistration =
    account.platform === 'whatsapp' && account.connection_mode === 'embedded_signup' && account.metadata.registered !== true;

  const register = () =>
    run(`register-${account.id}`, async () => {
      await callFunction('whatsapp-connect', { action: 'register', workspaceId, accountId: account.id });
      return `${account.display_name} can now send and receive messages.`;
    }, 'Number registered');

  const sync = () =>
    run(`sync-${account.id}`, async () => {
      const result = await callFunction<{ supported: boolean; fetched?: number; inserted?: number; named?: number; message?: string }>(
        'channel-sync',
        { workspaceId, accountId: account.id },
      );
      if (!result.supported) return result.message;
      const names = result.named ? `, ${result.named} customer name${result.named === 1 ? '' : 's'} added` : '';
      return `${result.inserted} new of ${result.fetched} messages imported${names}.`;
    }, `${account.display_name} synced`);

  const status =
    account.status === 'connected'
      ? <span className="badge badge-success"><span className="dot" /> Connected</span>
      : account.status === 'reauth_required'
        ? <span className="badge badge-danger"><span className="dot" /> Reconnect required</span>
        : <span className="badge">Disconnected</span>;

  return (
    <div className="panel-row" style={account.status === 'disconnected' ? { opacity: 0.6 } : undefined}>
      <PlatformIcon platform={account.platform} />
      <div className="grow min0 stack">
        <div className="row wrap">
          <h3 className="truncate">{account.display_name}</h3>
          {status}
          {account.connection_mode === 'sandbox' && <span className="badge badge-warn">Sandbox</span>}
          {account.metadata.webhook_subscribed === false && <span className="badge badge-warn">Webhook not subscribed</span>}
          {needsRegistration && account.status === 'connected' && <span className="badge badge-warn">Not registered</span>}
        </div>
        <span className="tiny muted">
          {PLATFORM_LABELS[account.platform]} · ID {account.external_id}
          {account.granted_scopes.length > 0 && <> · {account.granted_scopes.length} permissions</>}
        </span>
      </div>
      {account.status === 'connected' && (
        <div className="row">
          {can.manageChannels && needsRegistration && (
            <button className="btn btn-primary btn-sm" disabled={busy !== null} onClick={register}>
              {busy === `register-${account.id}` ? 'Registering…' : 'Register number'}
            </button>
          )}
          {can.sync && account.platform !== 'whatsapp' && (
            <button className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={sync}>
              <Icon name="refresh" size={13} /> {busy === `sync-${account.id}` ? 'Syncing…' : 'Sync'}
            </button>
          )}
          {can.manageChannels && (
            <button
              className="btn btn-danger btn-sm"
              disabled={busy !== null}
              onClick={() => {
                if (window.confirm(`Disconnect ${account.display_name}? Its stored access token will be deleted.`)) {
                  run(`disconnect-${account.id}`, async () => {
                    await disconnect.mutateAsync();
                    return 'Its access token was deleted. Reconnect it any time from this page.';
                  }, `${account.display_name} disconnected`);
                }
              }}
            >
              Disconnect
            </button>
          )}
        </div>
      )}
    </div>
  );
}
