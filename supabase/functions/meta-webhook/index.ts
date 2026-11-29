// Meta webhook: GET verify challenge; POST raw-body HMAC check, store, dedupe, ingest (500 => Meta retries).

import { getAccountWithToken } from '../_shared/channels.ts';
import { graph, requireEnv } from '../_shared/config.ts';
import { sha256Hex, timingSafeEqual, verifyMetaSignature } from '../_shared/crypto.ts';
import { log } from '../_shared/http.ts';
import { adminClient, unwrap } from '../_shared/supabase.ts';
import { storeAttachments } from '../_shared/media.ts';
import { type MessageEvent, type NormalizedEvent, parseWebhook } from '../_shared/webhook-parse.ts';

const MAX_BODY_BYTES = 1024 * 1024;

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

async function routeAccounts(event: NormalizedEvent, cache: Map<string, string[]>): Promise<string[]> {
  const key = `${event.platform}:${event.accountExternalId}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const rows = unwrap(
    await adminClient()
      .from('connected_accounts')
      .select('id')
      .eq('platform', event.platform)
      .eq('external_id', event.accountExternalId)
      .eq('status', 'connected'),
    'Routing webhook event',
  ) as { id: string }[];
  const ids = rows.map((r) => r.id);
  cache.set(key, ids);
  return ids;
}

interface AccountContext {
  workspaceId: string;
  token: string;
}

// Messenger and Instagram webhooks carry only a scoped ID, so look the name up once per new conversation.
async function lookupName(event: MessageEvent, token: string): Promise<string | null> {
  try {
    if (event.platform === 'facebook') {
      const profile = await graph().get<{ first_name?: string; last_name?: string; name?: string }>(event.customerId, token, {
        fields: 'first_name,last_name',
      });
      return [profile.first_name, profile.last_name].filter(Boolean).join(' ') || profile.name || null;
    }
    if (event.platform === 'instagram') {
      const profile = await graph().get<{ name?: string; username?: string }>(event.customerId, token, { fields: 'name,username' });
      return profile.name || (profile.username ? `@${profile.username}` : null);
    }
  } catch (error) {
    log('warn', 'webhook.profile_lookup_failed', { platform: event.platform, error: error instanceof Error ? error.message : String(error) });
  }
  return null;
}

async function applyEvents(events: NormalizedEvent[]): Promise<{ inserted: number; duplicates: number; unrouted: number }> {
  const db = adminClient();
  const routes = new Map<string, string[]>();
  const accounts = new Map<string, Promise<AccountContext>>();
  const stats = { inserted: 0, duplicates: 0, unrouted: 0 };

  const accountContext = (accountId: string) => {
    if (!accounts.has(accountId)) {
      accounts.set(accountId, getAccountWithToken(accountId).then(({ account, token }) => ({ workspaceId: account.workspace_id, token })));
    }
    return accounts.get(accountId)!;
  };

  for (const event of events) {
    const accountIds = await routeAccounts(event, routes);
    if (accountIds.length === 0) {
      stats.unrouted++;
      continue;
    }
    // The same asset can be connected to more than one workspace.
    for (const accountId of accountIds) {
      if (event.type === 'status') {
        unwrap(
          await db.rpc('update_delivery_status', {
            p_account_id: accountId,
            p_external_message_id: event.externalMessageId,
            p_status: event.status,
            p_error: event.error,
          }),
          'Updating delivery status',
        );
        continue;
      }

      let customerName = event.customerName;
      if (!customerName && event.direction === 'inbound' && event.kind === 'message' && event.platform !== 'whatsapp') {
        const existing = await db.from('conversations').select('customer_name')
          .eq('account_id', accountId).eq('kind', event.kind).eq('external_thread_id', event.threadId).maybeSingle();
        if (!existing.data?.customer_name) customerName = await lookupName(event, (await accountContext(accountId)).token);
      }

      const rows = unwrap(
        await db.rpc('ingest_message', {
          p_account_id: accountId,
          p_kind: event.kind,
          p_thread_id: event.threadId,
          p_external_message_id: event.externalMessageId,
          p_direction: event.direction,
          p_body: event.body,
          p_sent_at: event.sentAt,
          p_content_type: event.contentType,
          p_customer_id: event.customerId || null,
          p_customer_name: customerName,
          p_sender_id: event.direction === 'inbound' ? event.customerId : null,
          p_sender_name: event.direction === 'inbound' ? customerName : null,
          p_context: event.context,
        }),
        'Ingesting message',
      ) as { conversation_id: string; message_id: string; inserted: boolean }[];

      const row = rows[0];
      if (!row?.inserted) {
        stats.duplicates++;
        continue;
      }
      stats.inserted++;

      if (event.attachments.length > 0) {
        const { workspaceId, token } = await accountContext(accountId);
        const stored = await storeAttachments(event.attachments, {
          workspaceId,
          conversationId: row.conversation_id,
          messageId: row.message_id,
        }, token);
        unwrap(await db.from('messages').update({ attachments: stored }).eq('id', row.message_id), 'Saving attachments');
      }
    }
  }
  return stats;
}

Deno.serve(async (request) => {
  const requestId = crypto.randomUUID();
  const url = new URL(request.url);

  if (request.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token') ?? '';
    const challenge = url.searchParams.get('hub.challenge') ?? '';
    if (mode === 'subscribe' && timingSafeEqual(token, requireEnv('META_VERIFY_TOKEN'))) {
      return text(challenge, 200);
    }
    log('warn', 'webhook.verify_failed', { requestId });
    return text('Forbidden', 403);
  }

  if (request.method !== 'POST') return text('Method not allowed', 405);

  const declaredLength = Number(request.headers.get('content-length') ?? '0');
  if (declaredLength > MAX_BODY_BYTES) return text('Payload too large', 413);

  // Read raw bytes: re-serialized JSON would not match Meta's signature.
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > MAX_BODY_BYTES) return text('Payload too large', 413);

  const signatureValid = await verifyMetaSignature(raw, request.headers.get('x-hub-signature-256'), requireEnv('META_APP_SECRET'));
  if (!signatureValid) {
    log('warn', 'webhook.bad_signature', { requestId });
    return text('Invalid signature', 401);
  }

  let payload: { object?: string };
  try {
    payload = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return text('Invalid JSON', 400);
  }

  const db = adminClient();
  const payloadHash = await sha256Hex(raw);
  let eventId: string;
  let attempts = 0;

  const insert = await db
    .from('webhook_events')
    .insert({ payload_sha256: payloadHash, object: String(payload.object ?? 'unknown'), payload })
    .select('id')
    .single();

  if (insert.error) {
    if (insert.error.code !== '23505') {
      log('error', 'webhook.store_failed', { requestId, error: insert.error.message });
      return text('Storage unavailable', 500);
    }
    // Identical delivery seen before (Meta retry).
    const existing = unwrap(
      await db.from('webhook_events').select('id, status, attempts').eq('payload_sha256', payloadHash).single(),
      'Loading webhook event',
    ) as { id: string; status: string; attempts: number };
    if (existing.status === 'processed') {
      log('info', 'webhook.duplicate', { requestId, eventId: existing.id });
      return text('EVENT_RECEIVED', 200);
    }
    eventId = existing.id;
    attempts = existing.attempts;
  } else {
    eventId = insert.data.id;
  }

  try {
    const events = parseWebhook(payload);
    const stats = await applyEvents(events);
    await db.from('webhook_events')
      .update({ status: 'processed', processed_at: new Date().toISOString(), attempts: attempts + 1, last_error: null })
      .eq('id', eventId);
    log('info', 'webhook.processed', { requestId, eventId, object: payload.object, events: events.length, ...stats });
    return text('EVENT_RECEIVED', 200);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.from('webhook_events')
      .update({ status: 'failed', attempts: attempts + 1, last_error: message.slice(0, 500) })
      .eq('id', eventId);
    log('error', 'webhook.failed', { requestId, eventId, error: message });
    return text('Processing failed', 500);
  }
});
