// Channel persistence: OAuth state lifecycle, encrypted credential storage and lookup.

import { keyRing } from './config.ts';
import { decryptSecret, encryptSecret, randomToken, sha256Hex } from './crypto.ts';
import { HttpError } from './http.ts';
import { adminClient, unwrap } from './supabase.ts';
import type { Platform } from './webhook-parse.ts';

const STATE_TTL_MS = 10 * 60 * 1000;

/** Creates a single-use state. Only its hash is stored; the raw value goes to Meta and back. */
export async function createOAuthState(workspaceId: string, userId: string, purpose: Platform): Promise<string> {
  const state = randomToken(32);
  unwrap(
    await adminClient().from('oauth_states').insert({
      state_hash: await sha256Hex(state),
      workspace_id: workspaceId,
      user_id: userId,
      purpose,
      expires_at: new Date(Date.now() + STATE_TTL_MS).toISOString(),
    }),
    'Saving OAuth state',
  );
  return state;
}

export interface ConsumedState {
  workspace_id: string;
  user_id: string;
  purpose: Platform;
}

/** Atomically deletes and returns an unexpired state; replayed or expired states fail closed. */
export async function consumeOAuthState(state: unknown): Promise<ConsumedState> {
  if (typeof state !== 'string' || state.length < 32 || state.length > 128) {
    throw new HttpError(400, 'invalid_state', 'The connection request is invalid. Start again.');
  }
  const rows = unwrap(
    await adminClient()
      .from('oauth_states')
      .delete()
      .eq('state_hash', await sha256Hex(state))
      .gt('expires_at', new Date().toISOString())
      .select('workspace_id, user_id, purpose'),
    'Consuming OAuth state',
  );
  if (!rows?.length) throw new HttpError(400, 'invalid_state', 'This connection request expired or was already used. Start again.');
  return rows[0] as ConsumedState;
}

export interface SaveAccountInput {
  workspaceId: string;
  platform: Platform;
  externalId: string;
  displayName: string;
  connectionMode: 'oauth' | 'embedded_signup' | 'sandbox';
  metadata: Record<string, unknown>;
  grantedScopes: string[];
  connectedBy: string;
  tokenType: 'page' | 'business_integration' | 'system_user';
  accessToken: string;
  expiresAt: string | null;
}

/** Upserts the public account row, then stores its token encrypted and bound to the account ID. */
export async function saveConnectedAccount(input: SaveAccountInput): Promise<string> {
  const db = adminClient();
  const account = unwrap(
    await db
      .from('connected_accounts')
      .upsert(
        {
          workspace_id: input.workspaceId,
          platform: input.platform,
          external_id: input.externalId,
          display_name: input.displayName,
          status: 'connected',
          connection_mode: input.connectionMode,
          metadata: input.metadata,
          granted_scopes: input.grantedScopes,
          connected_by: input.connectedBy,
          connected_at: new Date().toISOString(),
        },
        { onConflict: 'workspace_id,platform,external_id' },
      )
      .select('id')
      .single(),
    'Saving connected account',
  ) as { id: string };

  const ring = keyRing();
  unwrap(
    await db.from('channel_credentials').upsert({
      account_id: account.id,
      workspace_id: input.workspaceId,
      token_type: input.tokenType,
      encrypted_token: await encryptSecret(input.accessToken, account.id, ring),
      key_version: ring.currentVersion,
      expires_at: input.expiresAt,
      last_validated_at: new Date().toISOString(),
    }),
    'Saving channel credential',
  );
  return account.id;
}

export interface ConnectedAccount {
  id: string;
  workspace_id: string;
  platform: Platform;
  external_id: string;
  display_name: string;
  status: string;
  connection_mode: string;
  metadata: Record<string, string>;
}

export async function getAccountWithToken(accountId: string): Promise<{ account: ConnectedAccount; token: string }> {
  const db = adminClient();
  const account = unwrap(
    await db.from('connected_accounts').select('*').eq('id', accountId).maybeSingle(),
    'Loading account',
  ) as ConnectedAccount | null;
  if (!account) throw new HttpError(404, 'account_not_found', 'Channel not found.');
  if (account.status !== 'connected') {
    throw new HttpError(409, 'channel_disconnected', 'This channel is disconnected. Reconnect it first.');
  }
  const credential = unwrap(
    await db.from('channel_credentials').select('encrypted_token').eq('account_id', accountId).maybeSingle(),
    'Loading credential',
  ) as { encrypted_token: string } | null;
  if (!credential) throw new HttpError(409, 'channel_disconnected', 'This channel has no stored credential. Reconnect it.');
  return { account, token: await decryptSecret(credential.encrypted_token, account.id, keyRing()) };
}

/** Called when Meta rejects a token (error 190): stop using it and ask an admin to reconnect. */
export async function markReauthRequired(accountId: string): Promise<void> {
  await adminClient().from('connected_accounts').update({ status: 'reauth_required' }).eq('id', accountId);
}

export async function audit(
  workspaceId: string,
  actorId: string | null,
  action: string,
  target: string,
  details: Record<string, unknown> = {},
): Promise<void> {
  await adminClient().from('audit_logs').insert({ workspace_id: workspaceId, actor_id: actorId, action, target, details });
}
