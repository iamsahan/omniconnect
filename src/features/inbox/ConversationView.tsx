import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, callFunction, rpc } from '../../lib/api';
import { PLATFORM_LABELS, type Conversation } from '../../lib/types';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { formatTime } from './InboxPage';
import { replyWindow, useMembers, useMessages, useNow, useOpenSends } from './hooks';

type SendResult = { operationId: string; status: 'sent' | 'failed' | 'uncertain' | 'sending'; replay?: boolean };

export function ConversationView({ conversation }: { conversation: Conversation }) {
  const { workspaceId, userId, role, can } = useWorkspace();
  const queryClient = useQueryClient();
  const messages = useMessages(conversation.id);
  const openSends = useOpenSends(conversation.id);
  const members = useMembers(workspaceId);
  const now = useNow();
  const window24h = replyWindow(conversation, now);

  const [draft, setDraft] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'info' | 'warn'; text: string } | null>(null);
  // One idempotency key per draft: retries after a timeout reuse it, so the server never sends twice.
  const operationId = useRef<string>(crypto.randomUUID());
  const bottomRef = useRef<HTMLDivElement>(null);

  const canReply =
    role === 'admin' || role === 'marketing' || (role === 'support_agent' && conversation.assigned_to === userId);
  const blockingSend = openSends.data?.[0];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.data?.length]);

  useEffect(() => {
    if (conversation.unread_count > 0 && canReply) {
      rpc('mark_conversation_read', { p_conversation_id: conversation.id }).catch(() => undefined);
    }
  }, [conversation.id, conversation.unread_count, canReply]);

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['conversations', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['messages', conversation.id] }),
      queryClient.invalidateQueries({ queryKey: ['sends', conversation.id] }),
    ]);

  const send = useMutation({
    mutationFn: () =>
      callFunction<SendResult>('send-reply', {
        operationId: operationId.current,
        conversationId: conversation.id,
        body: draft.trim(),
        confirmed: true,
      }),
    onSuccess: (result) => {
      if (result.status === 'sent') {
        setDraft('');
        operationId.current = crypto.randomUUID();
        setFeedback(result.replay ? { kind: 'info', text: 'This reply had already been sent.' } : null);
      } else if (result.status === 'uncertain') {
        setFeedback({ kind: 'warn', text: 'Meta did not confirm this reply. Check the platform before sending again.' });
      } else if (result.status === 'sending') {
        setFeedback({ kind: 'info', text: 'This reply is still being sent.' });
      }
    },
    onError: (error) => {
      if (error instanceof ApiError && error.body?.status === 'failed') {
        // Definitely not sent: a fresh key lets the user fix and retry.
        operationId.current = crypto.randomUUID();
      }
      setFeedback({
        kind: 'error',
        text:
          error instanceof ApiError && error.code === 'network_error'
            ? 'Network error. Press Send again: it is safe and will not send twice.'
            : error.message,
      });
    },
    onSettled: () => {
      setConfirming(false);
      invalidate();
    },
  });

  const resolve = useMutation({
    mutationFn: (delivered: boolean) => rpc('resolve_uncertain_send', { p_operation_id: blockingSend!.id, p_delivered: delivered }),
    onSuccess: () => {
      operationId.current = crypto.randomUUID();
      setFeedback(null);
      invalidate();
    },
    onError: (error) => setFeedback({ kind: 'error', text: error.message }),
  });

  const assign = useMutation({
    mutationFn: (assignee: string | null) => rpc('assign_conversation', { p_conversation_id: conversation.id, p_assignee: assignee }),
    onSettled: invalidate,
    onError: (error) => setFeedback({ kind: 'error', text: error.message }),
  });

  const setStatus = useMutation({
    mutationFn: (status: string) => rpc('set_conversation_status', { p_conversation_id: conversation.id, p_status: status }),
    onSettled: invalidate,
    onError: (error) => setFeedback({ kind: 'error', text: error.message }),
  });

  const assignable = (members.data ?? []).filter((m) => m.role !== 'analyst');
  const assigneeName = members.data?.find((m) => m.user_id === conversation.assigned_to);
  const composerDisabled = !canReply || !window24h.open || Boolean(blockingSend);

  return (
    <div className="thread">
      <header className="thread-header">
        <Link to={`/w/${workspaceId}/inbox`} className="link show-mobile">← Back</Link>
        <div className="grow min0">
          <h2 className="ellipsis">{conversation.customer_name ?? conversation.customer_external_id ?? 'Customer'}</h2>
          <div className="tiny muted">
            {PLATFORM_LABELS[conversation.platform]} {conversation.kind === 'comment' ? 'comment' : 'message'}
            {conversation.context.permalink && (
              <> · <a href={conversation.context.permalink} target="_blank" rel="noreferrer">View post</a></>
            )}
          </div>
        </div>
        <div className="row gap wrap">
          {can.assignAny ? (
            <select
              aria-label="Assignee"
              value={conversation.assigned_to ?? ''}
              onChange={(e) => assign.mutate(e.target.value || null)}
            >
              <option value="">Unassigned</option>
              {assignable.map((m) => (
                <option key={m.user_id} value={m.user_id}>{m.display_name || m.email}</option>
              ))}
            </select>
          ) : role === 'support_agent' && !conversation.assigned_to ? (
            <button className="btn btn-secondary btn-small" onClick={() => assign.mutate(userId)}>Assign to me</button>
          ) : (
            <span className="small muted">{assigneeName ? `Assigned to ${assigneeName.display_name || assigneeName.email}` : 'Unassigned'}</span>
          )}
          {canReply && (
            <select aria-label="Status" value={conversation.status} onChange={(e) => setStatus.mutate(e.target.value)}>
              <option value="open">Open</option>
              <option value="pending">Pending</option>
              <option value="resolved">Resolved</option>
            </select>
          )}
        </div>
      </header>

      <div className="messages" aria-live="polite">
        {messages.isLoading && <p className="muted">Loading messages…</p>}
        {messages.data?.map((m) => (
          <div key={m.id} className={`bubble ${m.direction}`}>
            {m.body || <em className="muted">[{m.content_type}]</em>}
            <div className="meta">
              {m.direction === 'inbound' && m.sender_name ? `${m.sender_name} · ` : ''}
              {formatTime(m.sent_at)}
              {m.direction === 'outbound' && m.delivery_status && m.delivery_status !== 'sent' ? ` · ${m.delivery_status}` : ''}
            </div>
            {m.delivery_status === 'failed' && m.delivery_error && <div className="meta delivery-error">Not delivered: {m.delivery_error}</div>}
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      {blockingSend && (
        <div className={`alert ${blockingSend.status === 'uncertain' ? 'alert-warn' : 'alert-info'}`} role="status">
          {blockingSend.status === 'sending' ? (
            <>A reply is being sent…</>
          ) : (
            <>
              <strong>Reply outcome unknown.</strong> “{truncate(blockingSend.body, 80)}” timed out before Meta confirmed it. It may
              or may not have been delivered, so OmniConnect will not resend it automatically. Check the conversation on{' '}
              {PLATFORM_LABELS[conversation.platform]}.
              {can.resolveUncertain ? (
                <div className="row gap top-gap">
                  <button className="btn btn-secondary btn-small" disabled={resolve.isPending} onClick={() => resolve.mutate(true)}>
                    It was delivered
                  </button>
                  <button className="btn btn-secondary btn-small" disabled={resolve.isPending} onClick={() => resolve.mutate(false)}>
                    It was not delivered
                  </button>
                </div>
              ) : (
                <div className="tiny">Ask an admin or marketing member to resolve it.</div>
              )}
            </>
          )}
        </div>
      )}

      {feedback && <div className={`alert alert-${feedback.kind}`} role="alert">{feedback.text}</div>}

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) setConfirming(true);
        }}
      >
        <div className={`window-indicator ${window24h.open ? '' : 'closed'}`}>{window24h.label}</div>
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            !canReply
              ? role === 'analyst'
                ? 'Analysts have read-only access.'
                : 'Assign this conversation to yourself to reply.'
              : !window24h.open
                ? 'The customer must message you before you can reply.'
                : 'Write a reply…'
          }
          maxLength={4096}
          rows={3}
          disabled={composerDisabled}
        />
        <div className="row spread">
          <span className="tiny muted">{draft.length}/4096</span>
          <button className="btn btn-primary" disabled={composerDisabled || !draft.trim() || send.isPending}>
            {send.isPending ? 'Sending…' : 'Send'}
          </button>
        </div>
      </form>

      {confirming && (
        <div className="modal-backdrop" role="presentation" onClick={() => !send.isPending && setConfirming(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="confirm-title">Send this reply?</h3>
            <p className="small muted">
              It will be sent to {conversation.customer_name ?? 'the customer'} on {PLATFORM_LABELS[conversation.platform]}
              {conversation.kind === 'comment' ? ' as a public comment reply' : ''}. Sent messages cannot be edited.
            </p>
            <blockquote className="quote">{draft.trim()}</blockquote>
            <div className="row gap end">
              <button className="btn btn-secondary" disabled={send.isPending} onClick={() => setConfirming(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={send.isPending} onClick={() => send.mutate()} autoFocus>
                {send.isPending ? 'Sending…' : 'Confirm and send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
