// Duplicate-safe reply: begin_send claim -> one Graph call -> complete_send (sent | failed | uncertain, never auto-retried).

import { getAccountWithToken, markReauthRequired, type ConnectedAccount } from '../_shared/channels.ts';
import { graph } from '../_shared/config.ts';
import { GraphError } from '../_shared/graph.ts';
import { badRequest, conflict, forbidden, json, jsonHandler, log, readJson } from '../_shared/http.ts';
import { checkOutboundFile, kindForMime, type OutboundKind, type Platform } from '../_shared/outbound-media.ts';
import { adminClient, requireUser, rpcError, unwrap, userClient } from '../_shared/supabase.ts';

interface Body {
  action?: 'prepare_upload' | 'send';
  operationId?: string;
  conversationId?: string;
  body?: string;
  confirmed?: boolean;
  attachment?: { path?: string };
  filename?: string;
  mimeType?: string;
  size?: number;
}

interface OutboundAttachment {
  kind: OutboundKind;
  path: string;
  mime_type: string;
  filename: string;
  size: number;
}

interface Conversation {
  id: string;
  account_id: string;
  kind: 'message' | 'comment';
  external_thread_id: string;
  customer_external_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Builds the Graph API call for each channel, conversation type and optional file (sent as a short-lived link). */
function buildRequest(
  account: ConnectedAccount,
  conversation: Conversation,
  text: string,
  file: { attachment: OutboundAttachment; url: string } | null,
): { path: string; body: unknown } {
  if (conversation.kind === 'comment') {
    return {
      path: account.platform === 'instagram'
        ? `${conversation.external_thread_id}/replies`
        : `${conversation.external_thread_id}/comments`,
      body: { message: text },
    };
  }
  const recipient = conversation.customer_external_id ?? conversation.external_thread_id;
  switch (account.platform) {
    case 'whatsapp': {
      if (!file) {
        return {
          path: `${account.external_id}/messages`,
          body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'text', text: { preview_url: false, body: text } },
        };
      }
      const { kind, filename } = file.attachment;
      const media: Record<string, string> = { link: file.url };
      if (text && kind !== 'audio') media.caption = text;
      if (kind === 'document') media.filename = filename;
      return {
        path: `${account.external_id}/messages`,
        body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: kind, [kind]: media },
      };
    }
    case 'facebook':
    case 'instagram': {
      const message = file
        ? { attachment: { type: file.attachment.kind === 'document' ? 'file' : file.attachment.kind, payload: { url: file.url, is_reusable: false } } }
        : { text };
      // Instagram messaging via Facebook Login is sent through the linked Page.
      return account.platform === 'facebook'
        ? { path: `${account.external_id}/messages`, body: { recipient: { id: recipient }, messaging_type: 'RESPONSE', message } }
        : { path: `${account.metadata.page_id}/messages`, body: { recipient: { id: recipient }, message } };
    }
  }
}

async function loadTarget(conversationId: string): Promise<{ conversation: Conversation & { workspace_id: string }; platform: Platform }> {
  const conversation = unwrap(
    await adminClient().from('conversations')
      .select('id, workspace_id, account_id, kind, platform, external_thread_id, customer_external_id')
      .eq('id', conversationId).single(),
    'Loading conversation',
  ) as Conversation & { workspace_id: string; platform: Platform };
  return { conversation, platform: conversation.platform };
}

/** Re-reads the uploaded object so limits are enforced on what was actually stored, not on what the client claimed. */
async function verifyUpload(path: string, platform: Platform, kind: 'message' | 'comment', hasText: boolean): Promise<OutboundAttachment> {
  const slash = path.lastIndexOf('/');
  const folder = path.slice(0, slash);
  const name = path.slice(slash + 1);
  const listing = unwrap(
    await adminClient().storage.from('message-media').list(folder, { search: name, limit: 1 }),
    'Checking upload',
  ) as { name: string; metadata?: { size?: number; mimetype?: string } }[] | null;
  const object = listing?.find((o) => o.name === name);
  if (!object?.metadata) throw badRequest('upload_missing', 'The file upload did not finish. Attach it again.');
  const mimeType = object.metadata.mimetype ?? 'application/octet-stream';
  const size = object.metadata.size ?? 0;
  const problem = checkOutboundFile(platform, kind, { mimeType, size }, hasText);
  if (problem) throw badRequest('attachment_not_allowed', problem);
  return { kind: kindForMime(mimeType), path, mime_type: mimeType, filename: name.replace(/^out-[0-9a-f-]{36}-/, ''), size };
}

function extractMessageId(result: Record<string, unknown>): string | null {
  const id = result.message_id ?? result.id ?? (result.messages as { id?: string }[] | undefined)?.[0]?.id;
  return typeof id === 'string' && id ? id : null;
}

async function complete(operationId: string, status: 'sent' | 'failed' | 'uncertain', extra: { id?: string; code?: string; message?: string } = {}) {
  unwrap(
    await adminClient().rpc('complete_send', {
      p_operation_id: operationId,
      p_status: status,
      p_external_message_id: extra.id ?? null,
      p_error_code: extra.code ?? null,
      p_error_message: extra.message ?? null,
    }),
    'Completing send',
  );
}

Deno.serve(
  jsonHandler('send-reply', async (request, requestId) => {
    await requireUser(request);
    const input = await readJson<Body>(request);

    if (input.action === 'prepare_upload') {
      if (!UUID.test(input.conversationId ?? '')) throw badRequest('invalid_request', 'Missing conversation.');
      const allowed = await userClient(request).rpc('can_reply_to', { p_conversation_id: input.conversationId });
      if (allowed.error) throw rpcError(allowed.error);
      if (allowed.data !== true) throw forbidden('You cannot reply in this conversation.');

      const { conversation, platform } = await loadTarget(input.conversationId!);
      const problem = checkOutboundFile(platform, conversation.kind, { mimeType: String(input.mimeType ?? ''), size: Number(input.size ?? 0) }, false);
      if (problem) throw badRequest('attachment_not_allowed', problem);

      const safeName = String(input.filename ?? 'file').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'file';
      const path = `${conversation.workspace_id}/${conversation.id}/out-${crypto.randomUUID()}-${safeName}`;
      const upload = unwrap(await adminClient().storage.from('message-media').createSignedUploadUrl(path), 'Creating upload URL') as {
        token: string;
        path: string;
      };
      return json(request, { path, token: upload.token });
    }

    if (!UUID.test(input.operationId ?? '') || !UUID.test(input.conversationId ?? '')) {
      throw badRequest('invalid_request', 'Missing operation or conversation.');
    }
    if (input.confirmed !== true) throw badRequest('confirmation_required', 'Confirm the reply before sending.');
    const text = (input.body ?? '').trim();
    const operationId = input.operationId!;

    let attachment: OutboundAttachment | null = null;
    if (input.attachment?.path) {
      const { conversation, platform } = await loadTarget(input.conversationId!);
      attachment = await verifyUpload(input.attachment.path, platform, conversation.kind, text.length > 0);
    }

    // Step 1: claim, as the caller so auth.uid() and role checks apply.
    const claim = await userClient(request).rpc('begin_send', {
      p_operation_id: operationId,
      p_conversation_id: input.conversationId,
      p_body: text,
      p_attachment: attachment,
    });
    if (claim.error) throw rpcError(claim.error);
    const claimed = claim.data as { status: string; replay: boolean; blocking_operation_id?: string };

    if (claimed.status === 'blocked') {
      throw conflict('send_blocked', 'Another reply is still in progress or has an unknown outcome. Check the platform first.', {
        blockingOperationId: claimed.blocking_operation_id,
      });
    }
    if (claimed.replay) {
      // Client retried after a timeout: report what happened, never send again.
      return json(request, { operationId, status: claimed.status, replay: true });
    }

    // Step 2: send exactly once.
    let dispatched = false;
    try {
      const conversation = unwrap(
        await adminClient().from('conversations')
          .select('id, account_id, kind, external_thread_id, customer_external_id')
          .eq('id', input.conversationId!).single(),
        'Loading conversation',
      ) as Conversation;
      const { account, token } = await getAccountWithToken(conversation.account_id);
      let file: { attachment: OutboundAttachment; url: string } | null = null;
      if (attachment) {
        const signed = unwrap(
          await adminClient().storage.from('message-media').createSignedUrl(attachment.path, 600),
          'Signing attachment',
        ) as { signedUrl: string };
        file = { attachment, url: signed.signedUrl };
      }
      const call = buildRequest(account, conversation, text, file);

      dispatched = true;
      const result = await graph().post<Record<string, unknown>>(call.path, token, call.body);
      const messageId = extractMessageId(result);

      if (!messageId) {
        await complete(operationId, 'uncertain', { code: 'missing_message_id', message: 'Meta returned no message ID' });
        return json(request, { operationId, status: 'uncertain' }, 202);
      }
      await complete(operationId, 'sent', { id: messageId });
      return json(request, { operationId, status: 'sent', externalMessageId: messageId });
    } catch (error) {
      const graphError = error instanceof GraphError ? error : null;
      const uncertain = dispatched && (!graphError || graphError.kind === 'ambiguous');
      const code = graphError ? `meta_${graphError.kind}` : dispatched ? 'unknown_outcome' : 'not_dispatched';
      const message = error instanceof Error ? error.message : String(error);

      await complete(operationId, uncertain ? 'uncertain' : 'failed', { code, message });
      if (graphError?.kind === 'auth') {
        const conversation = await adminClient().from('conversations').select('account_id').eq('id', input.conversationId!).single();
        if (conversation.data) await markReauthRequired(conversation.data.account_id);
      }
      log(uncertain ? 'warn' : 'info', 'send.not_confirmed', { requestId, operationId, uncertain, code, metaCode: graphError?.code });

      if (uncertain) {
        return json(request, { operationId, status: 'uncertain' }, 202);
      }
      const userMessage = graphError?.kind === 'auth'
        ? 'The channel authorization expired. An admin needs to reconnect it.'
        : graphError?.kind === 'rate_limit'
        ? 'Meta is rate limiting this channel. Try again in a few minutes.'
        : graphError
        ? `Meta rejected the reply: ${graphError.message}`
        : 'The reply could not be sent.';
      return json(request, { operationId, status: 'failed', error: { code, message: userMessage } }, 422);
    }
  }),
);
