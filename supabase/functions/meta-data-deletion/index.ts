// Meta data deletion callback (POST signed_request) and public status lookup (GET ?code).

import { appUrl, optionalEnv, requireEnv } from '../_shared/config.ts';
import { parseSignedRequest, randomToken } from '../_shared/crypto.ts';
import { log } from '../_shared/http.ts';
import { adminClient, unwrap } from '../_shared/supabase.ts';

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
  });

Deno.serve(async (request) => {
  const requestId = crypto.randomUUID();
  const db = adminClient();

  if (request.method === 'GET') {
    const code = new URL(request.url).searchParams.get('code') ?? '';
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(code)) return jsonResponse({ error: 'invalid_code' }, 400);
    const row = unwrap(
      await db.from('data_deletion_requests').select('status, requested_at, completed_at').eq('confirmation_code', code).maybeSingle(),
      'Loading deletion request',
    );
    return row ? jsonResponse(row) : jsonResponse({ error: 'not_found' }, 404);
  }

  if (request.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);

  const form = await request.formData().catch(() => null);
  const signedRequest = form?.get('signed_request');
  // Business app (channels) or the separate sign-in app may send the request; accept either secret.
  const secrets = [requireEnv('META_APP_SECRET'), optionalEnv('META_LOGIN_APP_SECRET')].filter((s): s is string => Boolean(s));
  let payload = null;
  for (const secret of secrets) {
    if (typeof signedRequest !== 'string') break;
    payload = await parseSignedRequest(signedRequest, secret);
    if (payload) break;
  }
  if (!payload) {
    log('warn', 'data_deletion.bad_signature', { requestId });
    return jsonResponse({ error: 'invalid_signed_request' }, 400);
  }

  const confirmationCode = randomToken(18);
  unwrap(
    await db.from('data_deletion_requests').insert({ confirmation_code: confirmationCode, meta_user_id: payload.user_id }),
    'Recording deletion request',
  );

  // Delete the Supabase user linked to this Facebook app-scoped ID.
  const lookup = await db.rpc('find_user_by_facebook_id', { p_provider_id: payload.user_id });
  if (lookup.error) log('error', 'data_deletion.lookup_failed', { requestId, error: lookup.error.message });
  const userId = typeof lookup.data === 'string' ? lookup.data : null;
  if (userId) {
    const { error } = await db.auth.admin.deleteUser(userId);
    if (error) log('error', 'data_deletion.delete_failed', { requestId, error: error.message });
  }

  await db.from('data_deletion_requests')
    .update({ status: 'completed', completed_at: new Date().toISOString() })
    .eq('confirmation_code', confirmationCode);

  log('info', 'data_deletion.completed', { requestId, matchedUser: Boolean(userId) });
  return jsonResponse({ url: `${appUrl()}/data-deletion?code=${confirmationCode}`, confirmation_code: confirmationCode });
});
