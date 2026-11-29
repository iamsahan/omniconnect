// WhatsApp connection (admin): Embedded Signup, sandbox test number, or Cloud API registration of a connected number.

import { audit, consumeOAuthState, getAccountWithToken, saveConnectedAccount } from '../_shared/channels.ts';
import { graph, metaApp, requireEnv } from '../_shared/config.ts';
import { debugToken, exchangeCode, expiresAtFromDebug, GraphError } from '../_shared/graph.ts';
import { badRequest, forbidden, HttpError, json, jsonHandler, log, notFound, readJson } from '../_shared/http.ts';
import { adminClient, requireRole, requireUser, unwrap } from '../_shared/supabase.ts';

interface Body {
  action?: string;
  workspaceId?: string;
  state?: string;
  code?: string;
  wabaId?: string;
  phoneNumberId?: string;
  accountId?: string;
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

interface Registration {
  registered: boolean;
  registration_error?: string;
}

/** Registers the number on the Cloud API (a new Embedded Signup number stays "Pending" until this runs). */
async function ensureRegistered(phoneNumberId: string, token: string): Promise<Registration> {
  try {
    const phone = await graph().get<{ platform_type?: string }>(phoneNumberId, token, { fields: 'platform_type' });
    if (phone.platform_type === 'CLOUD_API') return { registered: true };
    const pin = requireEnv('META_WA_REGISTRATION_PIN');
    if (!/^\d{6}$/.test(pin)) throw new Error('META_WA_REGISTRATION_PIN must be 6 digits');
    await graph().post(`${phoneNumberId}/register`, token, { messaging_product: 'whatsapp', pin });
    return { registered: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('warn', 'whatsapp.register_failed', { code: error instanceof GraphError ? error.code : undefined, error: message });
    return { registered: false, registration_error: message.slice(0, 300) };
  }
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
      const registration = await ensureRegistered(phone.id, token.access_token);

      const accountId = await saveConnectedAccount({
        workspaceId,
        platform: 'whatsapp',
        externalId: phone.id,
        displayName: phone.verified_name ? `${phone.verified_name} (${phone.display_phone_number})` : phone.display_phone_number,
        connectionMode: 'embedded_signup',
        metadata: {
          waba_id: body.wabaId,
          display_phone_number: phone.display_phone_number,
          quality_rating: phone.quality_rating ?? null,
          ...registration,
        },
        grantedScopes: info.scopes ?? [],
        connectedBy: user.id,
        tokenType: 'business_integration',
        accessToken: token.access_token,
        expiresAt: expiresAtFromDebug(info),
      });
      await audit(workspaceId, user.id, 'channel.connected', accountId, { platform: 'whatsapp', mode: 'embedded_signup' });
      return json(request, { accountId, displayName: phone.display_phone_number, registered: registration.registered });
    }

    if (body.action === 'sandbox') {
      const token = requireEnv('META_WA_SANDBOX_TOKEN');
      const wabaId = requireEnv('META_WA_SANDBOX_WABA_ID');
      const phoneNumberId = requireEnv('META_WA_SANDBOX_PHONE_NUMBER_ID');

      const info = await debugToken(metaApp(), token);
      // Meta's test WABA is app-scoped and often not assignable to a system user, so fall back to reading the number directly.
      let phone: PhoneNumber;
      let wabaReadable = true;
      try {
        phone = await verifyPhoneInWaba(wabaId, phoneNumberId, token);
      } catch (error) {
        if (!(error instanceof GraphError) || error.kind !== 'rejected') throw error;
        wabaReadable = false;
        phone = await graph().get<PhoneNumber>(phoneNumberId, token, { fields: 'id,display_phone_number,verified_name,quality_rating' });
      }
      let webhookSubscribed = true;
      try {
        await graph().post(`${wabaId}/subscribed_apps`, token);
      } catch (error) {
        webhookSubscribed = false;
        log('warn', 'whatsapp.sandbox_subscribe_failed', { error: error instanceof Error ? error.message : String(error) });
      }

      const accountId = await saveConnectedAccount({
        workspaceId,
        platform: 'whatsapp',
        externalId: phone.id,
        displayName: `Meta test number (${phone.display_phone_number})`,
        connectionMode: 'sandbox',
        metadata: {
          waba_id: wabaId,
          display_phone_number: phone.display_phone_number,
          sandbox: true,
          waba_readable: wabaReadable,
          webhook_subscribed: webhookSubscribed,
        },
        grantedScopes: info.scopes ?? [],
        connectedBy: user.id,
        tokenType: 'system_user',
        accessToken: token,
        expiresAt: expiresAtFromDebug(info),
      });
      await audit(workspaceId, user.id, 'channel.connected', accountId, { platform: 'whatsapp', mode: 'sandbox' });
      return json(request, { accountId, displayName: phone.display_phone_number });
    }

    if (body.action === 'register') {
      if (typeof body.accountId !== 'string') throw badRequest('invalid_account', 'Choose a WhatsApp number.');
      const { account, token } = await getAccountWithToken(body.accountId);
      if (account.workspace_id !== workspaceId || account.platform !== 'whatsapp') throw notFound('WhatsApp number not found.');

      const registration = await ensureRegistered(account.external_id, token);
      unwrap(
        await adminClient()
          .from('connected_accounts')
          .update({ metadata: { ...account.metadata, ...registration, ...(registration.registered ? { registration_error: null } : {}) } })
          .eq('id', account.id),
        'Saving registration status',
      );
      await audit(workspaceId, user.id, 'channel.registered', account.id, { registered: registration.registered });
      if (!registration.registered) {
        throw new HttpError(502, 'registration_failed', `Meta could not register this number: ${registration.registration_error}`);
      }
      return json(request, { registered: true });
    }

    throw badRequest('unknown_action', 'Unknown action.');
  }),
);
