import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import { checkOutboundFile, kindForMime, OUTBOUND_RULES } from '../../../supabase/functions/_shared/outbound-media';
import { ApiError, callFunction, rpc } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { PLATFORM_LABELS, type Conversation } from '../../lib/types';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { customerName } from './InboxPage';
import { Attachments } from './Attachments';
import { previewText, replyWindow, useMediaUrls, useMembers, useMessages, useNow, useOpenSends } from './hooks';

type SendResult = { operationId: string; status: 'sent' | 'failed' | 'uncertain' | 'sending'; replay?: boolean };

export function ConversationView({ conversation }: { conversation: Conversation }) {
  const { workspaceId, userId, role, can } = useWorkspace();
  const queryClient = useQueryClient();
  const messages = useMessages(conversation.id);
  const openSends = useOpenSends(conversation.id);
  const members = useMembers(workspaceId);
  const now = useNow();
  const mediaUrls = useMediaUrls(
    (messages.data ?? []).flatMap((m) => (m.attachments ?? []).map((a) => a.path).filter((p): p is string => Boolean(p))),
  );
  const window24h = replyWindow(conversation, now);

  const [draft, setDraft] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'info' | 'warn'; text: string } | null>(null);
  // One idempotency key per draft: retries after a timeout reuse it, so the server never sends twice.
  const operationId = useRef<string>(crypto.randomUUID());
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ file: File; preview: string | null } | null>(null);
  // The uploaded path belongs to the current operation, so a retry re-sends the same file instead of uploading again.
  const uploaded = useRef<{ operationId: string; path: string } | null>(null);
  const platformRules = OUTBOUND_RULES[conversation.platform];
  const fileKind = file ? kindForMime(file.file.type) : null;
  const textBlockedByFile = Boolean(file && fileKind && !platformRules.captionKinds.includes(fileKind));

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

  const clearFile = () => {
    if (file?.preview) URL.revokeObjectURL(file.preview);
    setFile(null);
    uploaded.current = null;
    if (fileInput.current) fileInput.current.value = '';
  };

  const pickFile = (picked: File | undefined) => {
    if (!picked) return;
    const problem = checkOutboundFile(conversation.platform, conversation.kind, { mimeType: picked.type, size: picked.size }, false);
    if (problem) {
      setFeedback({ kind: 'error', text: problem });
      if (fileInput.current) fileInput.current.value = '';
      return;
    }
    clearFile();
    setFeedback(null);
    setFile({ file: picked, preview: picked.type.startsWith('image/') ? URL.createObjectURL(picked) : null });
  };

  const uploadIfNeeded = async (): Promise<string | null> => {
    if (!file) return null;
    if (uploaded.current?.operationId === operationId.current) return uploaded.current.path;
    const target = await callFunction<{ path: string; token: string }>('send-reply', {
      action: 'prepare_upload',
      conversationId: conversation.id,
      filename: file.file.name,
      mimeType: file.file.type,
      size: file.file.size,
    });
    const { error } = await supabase.storage.from('message-media').uploadToSignedUrl(target.path, target.token, file.file, {
      contentType: file.file.type,
    });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    uploaded.current = { operationId: operationId.current, path: target.path };
    return target.path;
  };

  const send = useMutation({
    mutationFn: async () => {
      const path = await uploadIfNeeded();
      return callFunction<SendResult>('send-reply', {
        operationId: operationId.current,
        conversationId: conversation.id,
        body: textBlockedByFile ? '' : draft.trim(),
        attachment: path ? { path } : undefined,
        confirmed: true,
      });
    },
    onSuccess: (result) => {
      if (result.status === 'sent') {
        if (!textBlockedByFile) setDraft('');
        clearFile();
        operationId.current = crypto.randomUUID();
        setFeedback(result.replay ? { kind: 'info', text: 'This reply had already been sent.' } : null);
      } else if (result.status === 'uncertain') {
        setFeedback({ kind: 'warn', text: 'Meta did not confirm this reply. Check the platform before sending again.' });
      } else if (result.status === 'sending') {
        setFeedback({ kind: 'info', text: 'This reply is still being sent.' });
      }
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.body?.status === 'failed' || error.code === 'attachment_not_allowed')) {
        // Definitely not sent: a fresh key lets the user fix and retry.
        operationId.current = crypto.randomUUID();
        uploaded.current = null;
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
  const canSend = !composerDisabled && !send.isPending && (Boolean(file) || draft.trim().length > 0);
  const acceptTypes = Object.values(platformRules.kinds)
    .flatMap((rule) => (rule.types === 'any' ? ['application/*', 'text/plain'] : rule.types))
    .join(',');

  const statusOptions = (
    <>
      <option value="open">Open</option>
      <option value="pending">Pending</option>
      <option value="resolved">Resolved</option>
    </>
  );

  return (
    <div className="thread">
      <header className="thread-header">
        <Link to={`/w/${workspaceId}/inbox`} className="btn btn-ghost btn-sm show-mobile" aria-label="Back to conversations">
          <Icon name="arrowLeft" size={15} />
        </Link>
        <Avatar name={customerName(conversation)} platform={conversation.platform} />
        <div className="grow min0">
          <h2 className="truncate">{customerName(conversation)}</h2>
          <div className="tiny muted">
            {PLATFORM_LABELS[conversation.platform]} {conversation.kind === 'comment' ? 'comment' : 'message'}
            {conversation.context.permalink && (
              <> · <a href={conversation.context.permalink} target="_blank" rel="noreferrer">View post</a></>
            )}
          </div>
        </div>
        <div className="row wrap">
          {can.assignAny ? (
            <select className="select-sm" aria-label="Assignee" value={conversation.assigned_to ?? ''} onChange={(e) => assign.mutate(e.target.value || null)}>
              <option value="">Unassigned</option>
              {assignable.map((m) => (
                <option key={m.user_id} value={m.user_id}>{m.user_id === userId ? 'Me' : m.display_name || m.email}</option>
              ))}
            </select>
          ) : role === 'support_agent' && !conversation.assigned_to ? (
            <button className="btn btn-secondary btn-sm" onClick={() => assign.mutate(userId)}>Assign to me</button>
          ) : (
            <span className="small muted">{assigneeName ? `Assigned to ${assigneeName.user_id === userId ? 'you' : assigneeName.display_name || assigneeName.email}` : 'Unassigned'}</span>
          )}
          {canReply ? (
            <select className="select-sm" aria-label="Status" value={conversation.status} onChange={(e) => setStatus.mutate(e.target.value)}>
              {statusOptions}
            </select>
          ) : (
            <span className="badge">{conversation.status}</span>
          )}
        </div>
      </header>

      <div className="messages" aria-live="polite">
        {messages.isLoading && <p className="muted center">Loading messages…</p>}
        {messages.data?.map((m, index) => {
          const day = new Date(m.sent_at).toDateString();
          const showDay = index === 0 || new Date(messages.data![index - 1].sent_at).toDateString() !== day;
          return (
            <Fragment key={m.id}>
              {showDay && <div className="day-label">{dayLabel(m.sent_at)}</div>}
              <div className={`bubble ${m.direction} ${m.attachments?.length && !m.body ? 'media-only' : ''}`}>
                {m.attachments?.length > 0 && <Attachments items={m.attachments} urls={mediaUrls.data} />}
                {m.body ? m.body : m.attachments?.length ? null : <em className="muted">{previewText(`[${m.content_type}]`)}</em>}
                <div className="meta">
                  {m.direction === 'inbound' && m.sender_name ? `${m.sender_name} · ` : ''}
                  {new Date(m.sent_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  {m.direction === 'outbound' && m.delivery_status && m.delivery_status !== 'sent' ? ` · ${m.delivery_status}` : ''}
                </div>
                {m.delivery_status === 'failed' && m.delivery_error && <div className="delivery-error">Not delivered: {m.delivery_error}</div>}
              </div>
            </Fragment>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {blockingSend && (
        <div className={`notice ${blockingSend.status === 'uncertain' ? 'notice-warn' : 'notice-info'} thread-notice`} role="status">
          <Icon name="alert" size={15} />
          <div className="grow">
            {blockingSend.status === 'sending' ? (
              'A reply is being sent…'
            ) : (
              <>
                <strong>Reply outcome unknown.</strong> “{truncate(blockingSend.body, 80)}” timed out before Meta confirmed it. It may or
                may not have been delivered, so it will not be resent automatically. Check the conversation on{' '}
                {PLATFORM_LABELS[conversation.platform]}.
                {can.resolveUncertain ? (
                  <div className="row mt-8">
                    <button className="btn btn-secondary btn-sm" disabled={resolve.isPending} onClick={() => resolve.mutate(true)}>It was delivered</button>
                    <button className="btn btn-secondary btn-sm" disabled={resolve.isPending} onClick={() => resolve.mutate(false)}>It was not delivered</button>
                  </div>
                ) : (
                  <div className="tiny mt-8">Ask an admin or marketing member to resolve it.</div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {feedback && (
        <div className={`notice notice-${feedback.kind === 'error' ? 'error' : feedback.kind === 'warn' ? 'warn' : 'info'} thread-notice`} role="alert">
          <Icon name={feedback.kind === 'info' ? 'check' : 'alert'} size={15} />
          <span>{feedback.text}</span>
        </div>
      )}

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (canSend) setConfirming(true);
        }}
      >
        {file && (
          <div className="composer-file">
            {file.preview ? <img src={file.preview} alt="" /> : <span className="composer-file-icon"><Icon name="paperclip" size={16} /></span>}
            <span className="grow min0 stack" style={{ gap: 0 }}>
              <span className="truncate small" style={{ fontWeight: 550 }}>{file.file.name}</span>
              <span className="tiny muted">
                {formatSize(file.file.size)}
                {textBlockedByFile ? ` · ${PLATFORM_LABELS[conversation.platform]} sends files without text` : ''}
              </span>
            </span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFile} aria-label="Remove file" disabled={send.isPending}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && canSend) setConfirming(true);
          }}
          placeholder={
            !canReply
              ? role === 'analyst'
                ? 'Analysts have read-only access.'
                : 'Assign this conversation to yourself to reply.'
              : !window24h.open
                ? 'The customer must message you before you can reply.'
                : textBlockedByFile
                  ? 'Send the file first, then your message.'
                  : conversation.kind === 'comment'
                    ? 'Write a public reply…'
                    : file
                      ? 'Add a caption (optional)…'
                      : 'Write a reply…'
          }
          maxLength={4096}
          rows={3}
          disabled={composerDisabled || textBlockedByFile}
        />
        <div className="composer-footer">
          <span className={`window ${window24h.open ? '' : 'closed'}`}>
            <span className="dot" /> {window24h.label}
          </span>
          <div className="row">
            {draft.length > 3500 && <span className="tiny muted">{draft.length}/4096</span>}
            {conversation.kind === 'message' && (
              <>
                <input ref={fileInput} type="file" hidden accept={acceptTypes} onChange={(e) => pickFile(e.target.files?.[0])} />
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={composerDisabled || send.isPending}
                  onClick={() => fileInput.current?.click()}
                  aria-label="Attach a file"
                  title="Attach a photo, video, audio or document"
                >
                  <Icon name="paperclip" size={16} />
                </button>
              </>
            )}
            <button className="btn btn-primary btn-sm" disabled={!canSend}>
              {send.isPending ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      </form>

      {confirming && (
        <div className="modal-backdrop" role="presentation" onClick={() => !send.isPending && setConfirming(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title" onClick={(e) => e.stopPropagation()}>
            <h2 id="confirm-title">Send this reply?</h2>
            <p className="small muted">
              It goes to {customerName(conversation)} on {PLATFORM_LABELS[conversation.platform]}
              {conversation.kind === 'comment' ? ' as a public comment reply' : ''}. Sent messages cannot be edited.
            </p>
            {file && (
              <div className="composer-file" style={{ margin: '14px 0 0' }}>
                {file.preview ? <img src={file.preview} alt="" /> : <span className="composer-file-icon"><Icon name="paperclip" size={16} /></span>}
                <span className="truncate small">{file.file.name} · {formatSize(file.file.size)}</span>
              </div>
            )}
            {!textBlockedByFile && draft.trim() && <blockquote className="quote">{draft.trim()}</blockquote>}
            {(textBlockedByFile || !draft.trim()) && <div style={{ height: 18 }} />}
            <div className="row end">
              <button className="btn btn-ghost" disabled={send.isPending} onClick={() => setConfirming(false)}>Cancel</button>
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

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const truncate = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
