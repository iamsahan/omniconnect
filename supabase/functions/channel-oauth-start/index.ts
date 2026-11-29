// Starts a channel connection (admin): OAuth dialog URL for FB/IG, or a state for WhatsApp Embedded Signup.

import { createOAuthState } from '../_shared/channels.ts';
import { channelScopes, graphVersion, oauthCallbackUrl, optionalEnv, requireEnv } from '../_shared/config.ts';
import { badRequest, json, jsonHandler, readJson } from '../_shared/http.ts';
import { requireRole, requireUser } from '../_shared/supabase.ts';

interface Body {
  workspaceId?: string;
  platform?: string;
}

Deno.serve(
  jsonHandler('channel-oauth-start', async (request) => {
    const user = await requireUser(request);
    const body = await readJson<Body>(request);
    await requireRole(user.id, body.workspaceId, ['admin']);
    const workspaceId = body.workspaceId!;

    if (body.platform === 'whatsapp') {
      const state = await createOAuthState(workspaceId, user.id, 'whatsapp');
      return json(request, {
        state,
        appId: requireEnv('META_APP_ID'),
        configId: requireEnv('META_WHATSAPP_CONFIG_ID'),
        graphVersion: graphVersion(),
      });
    }

    if (body.platform !== 'facebook' && body.platform !== 'instagram') {
      throw badRequest('unsupported_platform', 'Choose Facebook, Instagram or WhatsApp.');
    }

    const state = await createOAuthState(workspaceId, user.id, body.platform);
    const dialog = new URL(`https://www.facebook.com/${graphVersion()}/dialog/oauth`);
    dialog.search = new URLSearchParams({
      client_id: requireEnv('META_APP_ID'),
      redirect_uri: oauthCallbackUrl(),
      state,
      response_type: 'code',
      // Facebook Login for Business uses a configuration; classic Facebook Login uses scopes.
      ...(optionalEnv('META_LOGIN_CONFIG_ID')
        ? { config_id: optionalEnv('META_LOGIN_CONFIG_ID')! }
        : { scope: channelScopes(body.platform).join(','), auth_type: 'rerequest' }),
    }).toString();

    return json(request, { authorizeUrl: dialog.toString() });
  }),
);
