// Duplicate-safe reply: begin_send claim -> one Graph call -> complete_send (sent | failed | uncertain, never auto-retried).

import { getAccountWithToken, markReauthRequired, type ConnectedAccount } from '../_shared/channels.ts';
import { graph } from '../_shared/config.ts';
import { GraphError } from '../_shared/graph.ts';
import { badRequest, conflict, json, jsonHandler, log, readJson } from '../_shared/http.ts';
import { adminClient, requireUser, rpcError, unwrap, userClient } from '../_shared/supabase.ts';

interface Body {
  operationId?: string;
  conversationId?: string;
  body?: string;
  confirmed?: boolean;
}

interface Conversation {
  id: string;
  account_id: string;
  kind: 'message' | 'comment';
  external_thread_id: string;
  customer_external_id: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Builds the Graph API call for each channel and conversation type. */
function buildRequest(account: ConnectedAccount, conversation: Conversation, text: string): { path: string; body: unknown } {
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
    case 'whatsapp':
      return {
        path: `${account.external_id}/messages`,
        body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, type: 'text', text: { preview_url: false, body: text } },
      };
    case 'facebook':
      return {
        path: `${account.external_id}/messages`,
        body: { recipient: { id: recipient }, messaging_type: 'RESPONSE', message: { text } },
      };
    case 'instagram':
      // Instagram messaging via Facebook Login is sent through the linked Page.
      return { path: `${account.metadata.page_id}/messages`, body: { recipient: { id: recipient }, message: { text } } };
  }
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
    if (!UUID.test(input.operationId ?? '') || !UUID.test(input.conversationId ?? '')) {
      throw badRequest('invalid_request', 'Missing operation or conversation.');
    }
    if (input.confirmed !== true) throw badRequest('confirmation_required', 'Confirm the reply before sending.');
    const text = (input.body ?? '').trim();
    const operationId = input.operationId!;

    // Step 1: claim, as the caller so auth.uid() and role checks apply.
    const claim = await userClient(request).rpc('begin_send', {
      p_operation_id: operationId,
      p_conversation_id: input.conversationId,
      p_body: text,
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
      const call = buildRequest(account, conversation, text);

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
