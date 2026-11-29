// WhatsApp connection (admin): Embedded Signup code exchange, or the server-configured sandbox test number.

import { audit, consumeOAuthState, saveConnectedAccount } from '../_shared/channels.ts';
import { graph, metaApp, requireEnv } from '../_shared/config.ts';
import { debugToken, exchangeCode, expiresAtFromDebug } from '../_shared/graph.ts';
import { badRequest, forbidden, HttpError, json, jsonHandler, readJson } from '../_shared/http.ts';
import { requireRole, requireUser } from '../_shared/supabase.ts';

interface Body {
  action?: string;
  workspaceId?: string;
  state?: string;
  code?: string;
  wabaId?: string;
  phoneNumberId?: string;
}

interface PhoneNumber {
  id: string;
  display_phone_number: string;
  verified_name?: string;
  quality_rating?: string;
}

const isMetaId = (value: unknown): value is string => typeof value === 'string' && /^\d{5,25}$/.test(value);

/** Confirms the phone number is registered under the WABA, using the token we were given. */
async function verifyPhoneInWaba(wabaId: string, phoneNumberId: string, token: string): Promise<PhoneNumber> {
  const phones = await graph().get<{ data: PhoneNumber[] }>(`${wabaId}/phone_numbers`, token, {
    fields: 'id,display_phone_number,verified_name,quality_rating',
  });
  const phone = phones.data.find((p) => p.id === phoneNumberId);
  if (!phone) {
    throw new HttpError(400, 'phone_not_in_waba', 'That phone number does not belong to the selected WhatsApp Business Account.');
  }
  return phone;
}

Deno.serve(
  jsonHandler('whatsapp-connect', async (request) => {
    const user = await requireUser(request);
    const body = await readJson<Body>(request);
    await requireRole(user.id, body.workspaceId, ['admin']);
    const workspaceId = body.workspaceId!;

    if (body.action === 'embedded_signup') {
      const state = await consumeOAuthState(body.state);
      if (state.purpose !== 'whatsapp' || state.workspace_id !== workspaceId || state.user_id !== user.id) {
        throw forbidden('This signup session does not belong to you.');
      }
      if (typeof body.code !== 'string' || !body.code) throw badRequest('missing_code', 'Signup did not return a code.');
      if (!isMetaId(body.wabaId) || !isMetaId(body.phoneNumberId)) {
        throw badRequest('missing_assets', 'Finish choosing a WhatsApp Business Account and phone number in the popup.');
      }

      const app = metaApp();
      // JS SDK codes are exchanged without redirect_uri.
      const token = await exchangeCode(app, body.code);
      const info = await debugToken(app, token.access_token);

      const wabaGrant = info.granular_scopes?.find((g) => g.scope === 'whatsapp_business_management');
      if (wabaGrant?.target_ids && !wabaGrant.target_ids.includes(body.wabaId)) {
        throw forbidden('The authorization does not include this WhatsApp Business Account.');
      }

      const phone = await verifyPhoneInWaba(body.wabaId, body.phoneNumberId, token.access_token);
      await graph().post(`${body.wabaId}/subscribed_apps`, token.access_token);

      const accountId = await saveConnectedAccount({
        workspaceId,
        platform: 'whatsapp',
        externalId: phone.id,
        displayName: phone.verified_name ? `${phone.verified_name} (${phone.display_phone_number})` : phone.display_phone_number,
        connectionMode: 'embedded_signup',
        metadata: { waba_id: body.wabaId, display_phone_number: phone.display_phone_number, quality_rating: phone.quality_rating ?? null },
        grantedScopes: info.scopes ?? [],
        connectedBy: user.id,
        tokenType: 'business_integration',
        accessToken: token.access_token,
        expiresAt: expiresAtFromDebug(info),
      });
      await audit(workspaceId, user.id, 'channel.connected', accountId, { platform: 'whatsapp', mode: 'embedded_signup' });
      return json(request, { accountId, displayName: phone.display_phone_number });
    }

    if (body.action === 'sandbox') {
      const token = requireEnv('META_WA_SANDBOX_TOKEN');
      const wabaId = requireEnv('META_WA_SANDBOX_WABA_ID');
      const phoneNumberId = requireEnv('META_WA_SANDBOX_PHONE_NUMBER_ID');

      const info = await debugToken(metaApp(), token);
      const phone = await verifyPhoneInWaba(wabaId, phoneNumberId, token);
      await graph().post(`${wabaId}/subscribed_apps`, token);

      const accountId = await saveConnectedAccount({
        workspaceId,
        platform: 'whatsapp',
        externalId: phone.id,
        displayName: `Meta test number (${phone.display_phone_number})`,
        connectionMode: 'sandbox',
        metadata: { waba_id: wabaId, display_phone_number: phone.display_phone_number, sandbox: true },
        grantedScopes: info.scopes ?? [],
        connectedBy: user.id,
        tokenType: 'system_user',
        accessToken: token,
        expiresAt: expiresAtFromDebug(info),
      });
      await audit(workspaceId, user.id, 'channel.connected', accountId, { platform: 'whatsapp', mode: 'sandbox' });
      return json(request, { accountId, displayName: phone.display_phone_number });
    }

    throw badRequest('unknown_action', 'Unknown action.');
  }),
);
