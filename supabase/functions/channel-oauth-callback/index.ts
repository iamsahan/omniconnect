// Meta OAuth callback: consume state, code -> long-lived token, discover assets, park them for user confirmation.

import { consumeOAuthState } from '../_shared/channels.ts';
import { appUrl, graph, keyRing, metaApp, oauthCallbackUrl } from '../_shared/config.ts';
import { encryptSecret } from '../_shared/crypto.ts';
import { debugToken, exchangeCode, exchangeForLongLivedToken, GraphError } from '../_shared/graph.ts';
import { HttpError, log } from '../_shared/http.ts';
import { adminClient, unwrap } from '../_shared/supabase.ts';

const PENDING_TTL_MS = 15 * 60 * 1000;

interface ManagedPage {
  id: string;
  name: string;
  access_token: string;
  tasks?: string[];
  instagram_business_account?: { id: string; username?: string; name?: string };
}

interface PagedResponse<T> {
  data: T[];
  paging?: { cursors?: { after?: string }; next?: string };
}

function redirectTo(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: `${appUrl()}${path}`, 'Cache-Control': 'no-store' } });
}

async function listManagedPages(userToken: string): Promise<ManagedPage[]> {
  const pages: ManagedPage[] = [];
  let after: string | undefined;
  // At most 5 x 100 Pages; enough for any single business login.
  for (let i = 0; i < 5; i++) {
    const response = await graph().get<PagedResponse<ManagedPage>>('me/accounts', userToken, {
      fields: 'id,name,access_token,tasks,instagram_business_account{id,username,name}',
      limit: '100',
      ...(after ? { after } : {}),
    });
    pages.push(...response.data);
    after = response.paging?.cursors?.after;
    if (!response.paging?.next || !after) break;
  }
  return pages;
}

Deno.serve(async (request) => {
  const requestId = crypto.randomUUID();
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });

  const url = new URL(request.url);
  const stateParam = url.searchParams.get('state');
  let workspaceId: string | undefined;

  try {
    const state = await consumeOAuthState(stateParam);
    workspaceId = state.workspace_id;
    if (state.purpose === 'whatsapp') throw new HttpError(400, 'invalid_state', 'Wrong flow for WhatsApp.');

    // User pressed "Cancel" or denied permissions.
    if (url.searchParams.get('error')) {
      log('info', 'oauth.cancelled', { requestId, reason: url.searchParams.get('error_reason') });
      return redirectTo(`/w/${workspaceId}/channels?error=cancelled`);
    }
    const code = url.searchParams.get('code');
    if (!code) throw new HttpError(400, 'missing_code', 'Meta did not return an authorization code.');

    // The user may have been demoted while on Meta's dialog.
    const membership = unwrap(
      await adminClient()
        .from('workspace_members')
        .select('role')
        .eq('workspace_id', state.workspace_id)
        .eq('user_id', state.user_id)
        .maybeSingle(),
      'Checking membership',
    ) as { role: string } | null;
    if (membership?.role !== 'admin') throw new HttpError(403, 'forbidden', 'Administrator access required.');

    const app = metaApp();
    const shortLived = await exchangeCode(app, code, oauthCallbackUrl());
    const longLived = await exchangeForLongLivedToken(app, shortLived.access_token);
    const tokenInfo = await debugToken(app, longLived.access_token);
    const grantedScopes = tokenInfo.scopes ?? [];

    const pages = await listManagedPages(longLived.access_token);
    const assets =
      state.purpose === 'facebook'
        ? pages.map((page) => ({
            id: page.id,
            name: page.name,
            token: page.access_token,
            pageId: page.id,
            tasks: page.tasks ?? [],
          }))
        : pages
            .filter((page) => page.instagram_business_account?.id)
            .map((page) => ({
              id: page.instagram_business_account!.id,
              name: page.instagram_business_account!.username
                ? `@${page.instagram_business_account!.username}`
                : page.instagram_business_account!.name ?? page.instagram_business_account!.id,
              token: page.access_token,
              pageId: page.id,
              pageName: page.name,
              tasks: page.tasks ?? [],
            }));

    if (assets.length === 0) {
      log('warn', 'oauth.no_assets', { requestId, purpose: state.purpose, pages: pages.length });
      return redirectTo(`/w/${workspaceId}/channels?error=${state.purpose === 'instagram' ? 'no_instagram_accounts' : 'no_pages'}`);
    }

    const pendingId = crypto.randomUUID();
    const tokens = Object.fromEntries(assets.map((a) => [a.id, a.token]));
    unwrap(
      await adminClient().from('pending_connections').insert({
        id: pendingId,
        workspace_id: state.workspace_id,
        user_id: state.user_id,
        platform: state.purpose,
        // Page tokens derived from a long-lived user token do not expire.
        encrypted_payload: await encryptSecret(JSON.stringify({ tokens }), pendingId, keyRing()),
        assets: assets.map(({ token: _token, ...publicFields }) => publicFields),
        granted_scopes: grantedScopes,
        expires_at: new Date(Date.now() + PENDING_TTL_MS).toISOString(),
      }),
      'Saving pending connection',
    );

    log('info', 'oauth.assets_discovered', { requestId, purpose: state.purpose, count: assets.length });
    return redirectTo(`/w/${workspaceId}/channels/confirm/${pendingId}`);
  } catch (error) {
    const code = error instanceof HttpError ? error.code : error instanceof GraphError ? `meta_${error.kind}` : 'connection_failed';
    log(error instanceof HttpError ? 'warn' : 'error', 'oauth.callback_failed', {
      requestId,
      code,
      error: error instanceof Error ? error.message : String(error),
    });
    return redirectTo(workspaceId ? `/w/${workspaceId}/channels?error=${code}` : `/connect-error?error=${code}`);
  }
});
