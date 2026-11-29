// Admin channel management: get_pending, confirm (selected assets), disconnect.

import { audit, getAccountWithToken, saveConnectedAccount } from '../_shared/channels.ts';
import { graph, keyRing } from '../_shared/config.ts';
import { decryptSecret } from '../_shared/crypto.ts';
import { badRequest, HttpError, json, jsonHandler, log, notFound, readJson } from '../_shared/http.ts';
import { adminClient, requireRole, requireUser, unwrap } from '../_shared/supabase.ts';

interface Body {
  action?: string;
  workspaceId?: string;
  pendingId?: string;
  assetIds?: unknown;
  accountId?: string;
}

interface PendingAsset {
  id: string;
  name: string;
  pageId: string;
  pageName?: string;
  tasks: string[];
}

interface PendingRow {
  id: string;
  workspace_id: string;
  user_id: string;
  platform: 'facebook' | 'instagram';
  encrypted_payload: string;
  assets: PendingAsset[];
  granted_scopes: string[];
  expires_at: string;
}

const WEBHOOK_FIELDS = {
  facebook: 'messages,message_echoes,feed',
  // IG events use the app-level subscription, but the linked Page must have the app installed.
  instagram: 'feed',
};

async function loadPending(workspaceId: string, userId: string, pendingId: unknown): Promise<PendingRow> {
  if (typeof pendingId !== 'string') throw badRequest('invalid_pending', 'Missing connection request.');
  const row = unwrap(
    await adminClient()
      .from('pending_connections')
      .select('*')
      .eq('id', pendingId)
      .eq('workspace_id', workspaceId)
      .eq('user_id', userId) // only the admin who authorized can confirm
      .gt('expires_at', new Date().toISOString())
      .maybeSingle(),
    'Loading pending connection',
  ) as PendingRow | null;
  if (!row) throw notFound('This connection request expired. Connect the channel again.');
  return row;
}

Deno.serve(
  jsonHandler('channel-connect', async (request, requestId) => {
    const user = await requireUser(request);
    const body = await readJson<Body>(request);
    await requireRole(user.id, body.workspaceId, ['admin']);
    const workspaceId = body.workspaceId!;

    switch (body.action) {
      case 'get_pending': {
        const pending = await loadPending(workspaceId, user.id, body.pendingId);
        return json(request, {
          platform: pending.platform,
          assets: pending.assets,
          grantedScopes: pending.granted_scopes,
          expiresAt: pending.expires_at,
        });
      }

      case 'confirm': {
        const pending = await loadPending(workspaceId, user.id, body.pendingId);
        const assetIds = Array.isArray(body.assetIds) ? body.assetIds.filter((id) => typeof id === 'string') : [];
        const chosen = pending.assets.filter((asset) => assetIds.includes(asset.id));
        if (chosen.length === 0) throw badRequest('no_assets_selected', 'Select at least one account to connect.');

        // Single use: delete first so a double-submit cannot connect twice.
        const deleted = unwrap(
          await adminClient().from('pending_connections').delete().eq('id', pending.id).select('id'),
          'Consuming pending connection',
        );
        if (!deleted?.length) throw new HttpError(409, 'already_confirmed', 'This request was already completed.');

        const { tokens } = JSON.parse(await decryptSecret(pending.encrypted_payload, pending.id, keyRing())) as {
          tokens: Record<string, string>;
        };

        const connected: { id: string; name: string; webhookSubscribed: boolean }[] = [];
        for (const asset of chosen) {
          const token = tokens[asset.id];
          let webhookSubscribed = true;
          try {
            await graph().post(`${asset.pageId}/subscribed_apps`, token, {
              subscribed_fields: WEBHOOK_FIELDS[pending.platform],
            });
          } catch (error) {
            webhookSubscribed = false;
            log('warn', 'channel.subscribe_failed', {
              requestId,
              platform: pending.platform,
              error: error instanceof Error ? error.message : String(error),
            });
          }

          const accountId = await saveConnectedAccount({
            workspaceId,
            platform: pending.platform,
            externalId: asset.id,
            displayName: asset.name,
            connectionMode: 'oauth',
            metadata: {
              page_id: asset.pageId,
              ...(asset.pageName ? { page_name: asset.pageName } : {}),
              tasks: asset.tasks,
              webhook_subscribed: webhookSubscribed,
            },
            grantedScopes: pending.granted_scopes,
            connectedBy: user.id,
            tokenType: 'page',
            accessToken: token,
            expiresAt: null,
          });
          await audit(workspaceId, user.id, 'channel.connected', accountId, { platform: pending.platform, externalId: asset.id });
          connected.push({ id: accountId, name: asset.name, webhookSubscribed });
        }
        return json(request, { connected });
      }

      case 'disconnect': {
        if (typeof body.accountId !== 'string') throw badRequest('invalid_account', 'Choose a channel.');
        const db = adminClient();
        const account = unwrap(
          await db.from('connected_accounts').select('id, workspace_id, platform, external_id, metadata, status')
            .eq('id', body.accountId).eq('workspace_id', workspaceId).maybeSingle(),
          'Loading account',
        ) as { id: string; platform: string; external_id: string; metadata: Record<string, string>; status: string } | null;
        if (!account) throw notFound('Channel not found.');

        // Best effort: uninstall the app from the Page unless another workspace still uses it.
        if (account.status === 'connected' && account.platform !== 'whatsapp') {
          const others = unwrap(
            await db.from('connected_accounts').select('id').eq('platform', account.platform)
              .eq('external_id', account.external_id).eq('status', 'connected').neq('id', account.id),
            'Checking shared assets',
          );
          if (!others?.length) {
            try {
              const { token } = await getAccountWithToken(account.id);
              await graph().delete(`${account.metadata.page_id}/subscribed_apps`, token);
            } catch (error) {
              log('warn', 'channel.unsubscribe_failed', { requestId, error: error instanceof Error ? error.message : String(error) });
            }
          }
        }

        unwrap(await db.from('channel_credentials').delete().eq('account_id', account.id), 'Deleting credential');
        unwrap(
          await db.from('connected_accounts').update({ status: 'disconnected' }).eq('id', account.id),
          'Updating account',
        );
        await audit(workspaceId, user.id, 'channel.disconnected', account.id);
        return json(request, { ok: true });
      }

      default:
        throw badRequest('unknown_action', 'Unknown action.');
    }
  }),
);
