import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Avatar } from '../../components/Brand';
import type { Conversation } from '../../lib/types';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { ConversationView } from './ConversationView';
import { previewText, useConversations, useInboxRealtime } from './hooks';

type Filter = 'all' | 'mine' | 'unassigned' | 'resolved';

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'Open' },
  { id: 'mine', label: 'Mine' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'resolved', label: 'Resolved' },
];

function matches(conversation: Conversation, filter: Filter, userId: string): boolean {
  if (filter === 'resolved') return conversation.status === 'resolved';
  if (conversation.status === 'resolved') return false;
  if (filter === 'mine') return conversation.assigned_to === userId;
  if (filter === 'unassigned') return conversation.assigned_to === null;
  return true;
}

export const customerName = (c: Conversation) => c.customer_name ?? c.customer_external_id ?? 'Customer';

export function InboxPage() {
  const { workspaceId, userId } = useWorkspace();
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const conversations = useConversations(workspaceId);
  const [filter, setFilter] = useState<Filter>('all');
  useInboxRealtime(workspaceId);

  const visible = useMemo(
    () => (conversations.data ?? []).filter((c) => matches(c, filter, userId)),
    [conversations.data, filter, userId],
  );
  const active = conversations.data?.find((c) => c.id === conversationId);
  const unread = (conversations.data ?? []).filter((c) => c.unread_count > 0 && c.status !== 'resolved').length;

  return (
    <div className="inbox">
      <section className={`inbox-list ${conversationId ? 'hide-mobile' : ''}`} aria-label="Conversations">
        <div className="inbox-list-header">
          <div className="row between">
            <h1 style={{ fontSize: 17 }}>Inbox</h1>
            {unread > 0 && <span className="tiny muted">{unread} unread</span>}
          </div>
          <div className="segmented" role="tablist">
            {FILTERS.map((f) => (
              <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? 'active' : ''} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {conversations.isLoading && <p className="empty">Loading…</p>}
        {conversations.error && <div className="notice notice-error" style={{ margin: 12 }}>Could not load conversations.</div>}
        {conversations.data?.length === 0 && (
          <div className="empty">
            <p style={{ color: 'var(--text)', fontWeight: 550 }}>No conversations yet</p>
            <p className="small mt-8">
              Connect a channel on the <Link to={`/w/${workspaceId}/channels`}>Channels</Link> page, then send it a message or comment.
            </p>
          </div>
        )}
        {conversations.data && conversations.data.length > 0 && visible.length === 0 && (
          <p className="empty small">Nothing here.</p>
        )}

        <ul className="conversation-list">
          {visible.map((c) => (
            <li key={c.id}>
              <button
                className={`conversation-item ${c.id === conversationId ? 'selected' : ''} ${c.unread_count > 0 ? 'unread' : ''}`}
                onClick={() => navigate(`/w/${workspaceId}/inbox/${c.id}`)}
              >
                <Avatar name={customerName(c)} platform={c.platform} />
                <span className="grow min0 stack" style={{ gap: 2 }}>
                  <span className="row between">
                    <span className="name truncate">{customerName(c)}</span>
                    <span className="time">{c.last_message_at ? formatTime(c.last_message_at) : ''}</span>
                  </span>
                  <span className="row between">
                    <span className="preview truncate">
                      {c.kind === 'comment' ? 'Comment: ' : ''}
                      {previewText(c.last_message_preview)}
                    </span>
                    {c.unread_count > 0 && <span className="count">{c.unread_count}</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className={`thread-pane ${conversationId ? '' : 'hide-mobile'}`}>
        {active ? (
          <ConversationView key={active.id} conversation={active} />
        ) : (
          <div className="full-center muted" style={{ minHeight: '100%' }}>
            {conversationId && conversations.data ? 'This conversation is not available to your role.' : 'Select a conversation to read and reply.'}
          </div>
        )}
      </section>
    </div>
  );
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' });
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}
