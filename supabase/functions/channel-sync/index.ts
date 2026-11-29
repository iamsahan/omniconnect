// Backfills recent FB/IG threads and comments via the idempotent ingest path (WhatsApp has no history API).

import { audit, getAccountWithToken, markReauthRequired, type ConnectedAccount } from '../_shared/channels.ts';
import { graph } from '../_shared/config.ts';
import { GraphError } from '../_shared/graph.ts';
import { storeAttachments } from '../_shared/media.ts';
import type { InboundAttachment } from '../_shared/webhook-parse.ts';
import { badRequest, HttpError, json, jsonHandler, notFound, readJson } from '../_shared/http.ts';
import { adminClient, requireRole, requireUser, unwrap } from '../_shared/supabase.ts';

interface Body {
  workspaceId?: string;
  accountId?: string;
}

interface IngestInput {
  kind: 'message' | 'comment';
  threadId: string;
  messageId: string;
  direction: 'inbound' | 'outbound';
  body: string;
  sentAt: string;
  customerId: string | null;
  customerName: string | null;
  context?: Record<string, string>;
  contentType?: string;
  attachments?: InboundAttachment[];
}

interface GraphUser {
  id: string;
  name?: string;
  username?: string;
}

interface GraphMessage {
  id: string;
  message?: string;
  from?: GraphUser;
  created_time: string;
  sticker?: string;
  attachments?: {
    data: { mime_type?: string; name?: string; image_data?: { url?: string }; video_data?: { url?: string }; file_url?: string }[];
  };
}

// Graph conversation attachments use a different shape from webhooks; map them to the same InboundAttachment.
function graphAttachments(message: GraphMessage): InboundAttachment[] {
  const result: InboundAttachment[] = [];
  if (message.sticker) result.push({ kind: 'sticker', url: message.sticker });
  for (const a of message.attachments?.data ?? []) {
    if (a.image_data?.url) result.push({ kind: 'image', url: a.image_data.url, mimeType: a.mime_type });
    else if (a.video_data?.url) result.push({ kind: 'video', url: a.video_data.url, mimeType: a.mime_type });
    else if (a.file_url) {
      result.push({ kind: a.mime_type?.startsWith('audio/') ? 'audio' : 'document', url: a.file_url, mimeType: a.mime_type, filename: a.name });
    }
  }
  return result;
}

interface GraphConversation {
  id: string;
  participants?: { data: GraphUser[] };
  messages?: { data: GraphMessage[] };
}

async function ingest(account: ConnectedAccount, token: string, item: IngestInput): Promise<boolean> {
  const db = adminClient();
  const rows = unwrap(
    await db.rpc('ingest_message', {
      p_account_id: account.id,
      p_kind: item.kind,
      p_thread_id: item.threadId,
      p_external_message_id: item.messageId,
      p_direction: item.direction,
      p_body: item.body,
      p_sent_at: item.sentAt,
      p_content_type: item.contentType ?? 'text',
      p_customer_id: item.customerId,
      p_customer_name: item.customerName,
      p_sender_id: item.direction === 'inbound' ? item.customerId : null,
      p_sender_name: item.direction === 'inbound' ? item.customerName : null,
      p_context: item.context ?? {},
    }),
    'Ingesting synced message',
  ) as { conversation_id: string; message_id: string | null; inserted: boolean }[];
  const inserted = rows[0]?.inserted ?? false;

  // Store media for new messages, and repair earlier imports that were saved without it.
  if (item.attachments?.length) {
    const existing = unwrap(
      await db.from('messages').select('id, conversation_id, attachments')
        .eq('account_id', account.id).eq('external_message_id', item.messageId).maybeSingle(),
      'Loading synced message',
    ) as { id: string; conversation_id: string; attachments: unknown[] } | null;
    if (existing && existing.attachments.length === 0) {
      const stored = await storeAttachments(item.attachments, {
        workspaceId: account.workspace_id,
        conversationId: existing.conversation_id,
        messageId: existing.id,
      }, token);
      unwrap(
        await db.from('messages').update({ attachments: stored, content_type: item.contentType ?? 'text' }).eq('id', existing.id),
        'Saving synced attachments',
      );
    }
  }
  return inserted;
}

async function syncThreads(account: ConnectedAccount, token: string, ownId: string): Promise<IngestInput[]> {
  const platform = account.platform === 'instagram' ? 'instagram' : 'messenger';
  const response = await graph().get<{ data: GraphConversation[] }>(`${account.metadata.page_id}/conversations`, token, {
    platform,
    fields: 'participants,messages.limit(20){id,message,from,created_time,sticker,attachments{mime_type,name,image_data,video_data,file_url}}',
    limit: '25',
  });
  const items: IngestInput[] = [];
  for (const thread of response.data) {
    const customer = thread.participants?.data.find((p) => p.id !== ownId && p.id !== account.metadata.page_id);
    if (!customer) continue;
    for (const message of thread.messages?.data ?? []) {
      const inbound = message.from?.id === customer.id;
      const attachments = graphAttachments(message);
      items.push({
        kind: 'message',
        threadId: customer.id,
        messageId: message.id,
        direction: inbound ? 'inbound' : 'outbound',
        body: message.message ?? '',
        sentAt: message.created_time,
        customerId: customer.id,
        customerName: customer.name ?? customer.username ?? null,
        attachments,
        contentType: message.message ? 'text' : attachments[0]?.kind ?? 'text',
      });
    }
  }
  return items;
}

async function syncFacebookComments(account: ConnectedAccount, token: string): Promise<IngestInput[]> {
  const response = await graph().get<{ data: { id: string; comments?: { data: GraphMessage[] } }[] }>(
    `${account.external_id}/posts`,
    token,
    { fields: 'id,comments.limit(25){id,message,from,created_time}', limit: '10' },
  );
  return response.data.flatMap((post) =>
    (post.comments?.data ?? [])
      .filter((comment) => comment.from && comment.from.id !== account.external_id)
      .map((comment) => ({
        kind: 'comment' as const,
        threadId: comment.id,
        messageId: comment.id,
        direction: 'inbound' as const,
        body: comment.message ?? '',
        sentAt: comment.created_time,
        customerId: comment.from!.id,
        customerName: comment.from!.name ?? null,
        context: { post_id: post.id },
      }))
  );
}

async function syncInstagramComments(account: ConnectedAccount, token: string): Promise<IngestInput[]> {
  const response = await graph().get<{
    data: { id: string; permalink?: string; comments?: { data: { id: string; text?: string; timestamp: string; username?: string; from?: GraphUser }[] } }[];
  }>(`${account.external_id}/media`, token, {
    fields: 'id,permalink,comments.limit(25){id,text,timestamp,username,from}',
    limit: '10',
  });
  return response.data.flatMap((media) =>
    (media.comments?.data ?? [])
      .filter((comment) => comment.from?.id !== account.external_id)
      .map((comment) => ({
        kind: 'comment' as const,
        threadId: comment.id,
        messageId: comment.id,
        direction: 'inbound' as const,
        body: comment.text ?? '',
        sentAt: comment.timestamp,
        customerId: comment.from?.id ?? null,
        customerName: comment.username ?? comment.from?.username ?? null,
        context: { media_id: media.id, ...(media.permalink ? { permalink: media.permalink } : {}) },
      }))
  );
}

// Conversations created before name lookup existed (or when it failed) show only a scoped ID; fill those in.
async function backfillNames(account: ConnectedAccount, token: string): Promise<number> {
  const db = adminClient();
  const missing = unwrap(
    await db.from('conversations').select('id, customer_external_id')
      .eq('account_id', account.id).eq('kind', 'message').is('customer_name', null).limit(50),
    'Loading unnamed conversations',
  ) as { id: string; customer_external_id: string | null }[];

  let named = 0;
  for (const conversation of missing) {
    if (!conversation.customer_external_id) continue;
    try {
      const profile = await graph().get<{ first_name?: string; last_name?: string; name?: string; username?: string }>(
        conversation.customer_external_id,
        token,
        { fields: account.platform === 'instagram' ? 'name,username' : 'first_name,last_name' },
      );
      const name = [profile.first_name, profile.last_name].filter(Boolean).join(' ') || profile.name || (profile.username ? `@${profile.username}` : '');
      if (!name) continue;
      await db.from('conversations').update({ customer_name: name }).eq('id', conversation.id);
      named++;
    } catch {
      // Profile not available (privacy settings or expired window): keep the ID.
    }
  }
  return named;
}

Deno.serve(
  jsonHandler('channel-sync', async (request) => {
    const user = await requireUser(request);
    const body = await readJson<Body>(request);
    await requireRole(user.id, body.workspaceId, ['admin', 'marketing']);
    if (typeof body.accountId !== 'string') throw badRequest('invalid_account', 'Choose a channel.');

    const owner = unwrap(
      await adminClient().from('connected_accounts').select('workspace_id').eq('id', body.accountId).maybeSingle(),
      'Loading account',
    ) as { workspace_id: string } | null;
    if (!owner || owner.workspace_id !== body.workspaceId) throw notFound('Channel not found.');

    const { account, token } = await getAccountWithToken(body.accountId);
    if (account.platform === 'whatsapp') {
      return json(request, { supported: false, message: 'WhatsApp messages arrive in real time via webhooks; there is no history to import.' });
    }

    let items: IngestInput[];
    try {
      const [threads, comments] = await Promise.all([
        syncThreads(account, token, account.external_id),
        account.platform === 'facebook' ? syncFacebookComments(account, token) : syncInstagramComments(account, token),
      ]);
      items = [...threads, ...comments];
    } catch (error) {
      if (error instanceof GraphError && error.kind === 'auth') {
        await markReauthRequired(account.id);
        throw new HttpError(409, 'reauth_required', 'The channel authorization expired. Reconnect it.');
      }
      if (error instanceof GraphError) throw new HttpError(502, `meta_${error.kind}`, `Meta returned an error: ${error.message}`);
      throw error;
    }

    let inserted = 0;
    for (const item of items) if (await ingest(account, token, item)) inserted++;
    const named = await backfillNames(account, token);
    await audit(account.workspace_id, user.id, 'channel.synced', account.id, { fetched: items.length, inserted, named });
    return json(request, { supported: true, fetched: items.length, inserted, named });
  }),
);
