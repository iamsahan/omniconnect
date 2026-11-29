import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Conversation } from '../../lib/types';
import { PlatformIcon } from '../channels/ChannelsPage';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { ConversationView } from './ConversationView';
import { useConversations, useInboxRealtime } from './hooks';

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

  return (
    <div className="inbox">
      <section className={`inbox-list ${conversationId ? 'hide-mobile' : ''}`} aria-label="Conversations">
        <div className="tabs" role="tablist">
          {FILTERS.map((f) => (
            <button key={f.id} role="tab" aria-selected={filter === f.id} className={filter === f.id ? 'active' : ''} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
        {conversations.isLoading && <p className="muted pad">Loading…</p>}
        {conversations.error && <p className="alert alert-error">Could not load conversations.</p>}
        {conversations.data?.length === 0 && (
          <div className="empty pad">
            <p>No conversations yet.</p>
            <p className="small muted">
              Connect a channel on the <Link to={`/w/${workspaceId}/channels`}>Channels</Link> page, then message or comment on it.
            </p>
          </div>
        )}
        <ul className="conversation-list">
          {visible.map((c) => (
            <li key={c.id}>
              <button className={`conversation-item ${c.id === conversationId ? 'selected' : ''}`} onClick={() => navigate(`/w/${workspaceId}/inbox/${c.id}`)}>
                <PlatformIcon platform={c.platform} />
                <span className="grow min0">
                  <span className="row spread">
                    <strong className="ellipsis">{c.customer_name ?? c.customer_external_id ?? 'Customer'}</strong>
                    <span className="tiny muted">{c.last_message_at ? formatTime(c.last_message_at) : ''}</span>
                  </span>
                  <span className="row spread">
                    <span className="small muted ellipsis">
                      {c.kind === 'comment' ? 'Comment · ' : ''}
                      {c.last_message_preview}
                    </span>
                    {c.unread_count > 0 && <span className="count">{c.unread_count}</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className={`inbox-thread ${conversationId ? '' : 'hide-mobile'}`}>
        {active ? (
          <ConversationView key={active.id} conversation={active} />
        ) : (
          <div className="empty page-center muted">
            {conversationId && conversations.data ? 'This conversation is not available to your role.' : 'Select a conversation.'}
          </div>
        )}
      </section>
    </div>
  );
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

