import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Avatar, PlatformIcon } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import { rpc } from '../../lib/api';
import { PLATFORM_LABELS, type Platform } from '../../lib/types';
import { useNow } from '../inbox/hooks';
import { useWorkspace } from '../workspaces/WorkspaceLayout';
import { compact, LineChart, SegmentedBar, Sparkline } from './charts';

interface Overview {
  days: number;
  status: { open: number; pending: number; resolved: number; unassigned: number };
  received: number;
  received_prev: number;
  sent: number;
  daily: { day: string; received: number; sent: number }[];
  by_platform: { platform: Platform; conversations: number }[];
  median_first_response_seconds: number | null;
  reply_rate: number | null;
  attention: { id: string; name: string; platform: Platform; last_inbound_at: string }[];
}

const RANGES = [7, 14, 30] as const;

function duration(seconds: number | null): string {
  if (seconds === null) return 'No replies yet';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

function timeLeft(lastInbound: string, now: number): string {
  const ms = new Date(lastInbound).getTime() + 86_400_000 - now;
  if (ms <= 0) return 'Window closed';
  const hours = Math.floor(ms / 3_600_000);
  const minutes = Math.floor((ms % 3_600_000) / 60_000);
  return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
}

export function OverviewPage() {
  const { workspaceId, workspaceName } = useWorkspace();
  const [days, setDays] = useState<(typeof RANGES)[number]>(14);
  const now = useNow(60_000);

  const overview = useQuery({
    queryKey: ['overview', workspaceId, days],
    refetchInterval: 60_000,
    queryFn: () =>
      rpc<Overview>('workspace_overview', {
        p_workspace_id: workspaceId,
        p_days: days,
        p_tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
  });

  const data = overview.data;
  const change = data && data.received_prev > 0 ? (data.received - data.received_prev) / data.received_prev : null;
  const maxChannel = Math.max(1, ...(data?.by_platform.map((p) => p.conversations) ?? [1]));

  return (
    <div className="page" style={{ maxWidth: 1180 }}>
      <header className="page-header">
        <div>
          <h1>Overview</h1>
          <p>How {workspaceName} is handling customer conversations across every connected channel.</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r} role="radio" aria-checked={days === r} className={days === r ? 'active' : ''} onClick={() => setDays(r)}>
              {r} days
            </button>
          ))}
        </div>
      </header>

      {overview.error && <div className="notice notice-error"><Icon name="alert" size={15} /> Could not load the overview. {overview.error.message}</div>}
      {overview.isLoading && <p className="muted">Loading…</p>}

      {data && (
        <div className="stack-lg">
          <section className="overview-grid" aria-label="Key numbers">
            <div className="card stat">
              <span className="stat-label">Open conversations</span>
              <span className="stat-value">{compact(data.status.open + data.status.pending)}</span>
              <span className="stat-foot">{data.status.pending} pending a customer reply</span>
            </div>
            <div className="card stat">
              <span className="stat-label">Unassigned</span>
              <span className="stat-value">{compact(data.status.unassigned)}</span>
              <span className="stat-foot">
                {data.status.unassigned > 0 ? <Link to="../inbox">Assign in Inbox</Link> : 'Every open conversation has an owner'}
              </span>
            </div>
            <div className="card stat">
              <span className="stat-label">Messages received</span>
              <span className="stat-value">{compact(data.received)}</span>
              <span className="stat-foot">
                {change === null ? (
                  <span>Last {data.days} days</span>
                ) : (
                  <span>
                    <span className={change >= 0 ? 'delta-up' : 'delta-down'}>
                      {change >= 0 ? '+' : ''}
                      {Math.round(change * 100)}%
                    </span>{' '}
                    vs prior period
                  </span>
                )}
                <Sparkline values={data.daily.map((d) => d.received)} />
              </span>
            </div>
            <div className="card stat">
              <span className="stat-label">Median first response</span>
              <span className="stat-value">{duration(data.median_first_response_seconds)}</span>
              <span className="stat-foot">
                {data.reply_rate === null ? `Last ${data.days} days` : `${Math.round(data.reply_rate * 100)}% of new conversations answered`}
              </span>
            </div>
          </section>

          <section className="chart-row">
            <div className="card chart-card">
              <div className="chart-head">
                <div>
                  <h2>Message volume</h2>
                  <p className="tiny muted">Per day, last {data.days} days</p>
                </div>
                <div className="legend">
                  <span className="legend-item"><span className="swatch" style={{ background: 'var(--series-1)' }} /> Received</span>
                  <span className="legend-item"><span className="swatch" style={{ background: 'var(--series-2)' }} /> Sent</span>
                </div>
              </div>
              <LineChart
                height={276}
                data={data.daily}
                series={[
                  { key: 'received', name: 'Received', color: 'var(--series-1)' },
                  { key: 'sent', name: 'Sent', color: 'var(--series-2)' },
                ]}
              />
              <details className="data-table">
                <summary>View as table</summary>
                <table>
                  <thead><tr><th>Day</th><th>Received</th><th>Sent</th></tr></thead>
                  <tbody>
                    {data.daily.map((d) => (
                      <tr key={d.day}>
                        <td>{new Date(`${d.day}T00:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}</td>
                        <td>{d.received}</td>
                        <td>{d.sent}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </div>

            <div className="stack-lg" style={{ gap: 12 }}>
              <div className="card chart-card">
                <div className="chart-head">
                  <div>
                    <h2>Conversations by channel</h2>
                    <p className="tiny muted">With activity in the last {data.days} days</p>
                  </div>
                </div>
                {data.by_platform.length === 0 && <p className="muted small">No activity in this period.</p>}
                {data.by_platform.map((p) => (
                  <div key={p.platform} className="hbar" title={`${PLATFORM_LABELS[p.platform]}: ${p.conversations}`}>
                    <span className="row min0"><PlatformIcon platform={p.platform} size={13} /> <span className="truncate">{PLATFORM_LABELS[p.platform]}</span></span>
                    <span className="hbar-track"><span className="hbar-fill" style={{ display: 'block', width: `${(p.conversations / maxChannel) * 100}%` }} /></span>
                    <span className="hbar-value">{compact(p.conversations)}</span>
                  </div>
                ))}
              </div>

              <div className="card chart-card">
                <div className="chart-head">
                  <div>
                    <h2>Conversation status</h2>
                    <p className="tiny muted">All conversations you can see</p>
                  </div>
                </div>
                <SegmentedBar
                  parts={[
                    { key: 'open', name: 'Open', value: data.status.open, color: 'var(--series-1)' },
                    { key: 'pending', name: 'Pending', value: data.status.pending, color: 'var(--series-2)' },
                    { key: 'resolved', name: 'Resolved', value: data.status.resolved, color: 'var(--series-3)' },
                  ]}
                />
              </div>
            </div>
          </section>

          <section>
            <div className="section-title">
              <h2>Needs a reply</h2>
              <span className="tiny muted">Unanswered messages, closest to the 24-hour limit first</span>
            </div>
            <div className="panel">
              {data.attention.length === 0 && <p className="empty small">You are all caught up.</p>}
              {data.attention.map((a) => (
                <Link key={a.id} to={`../inbox/${a.id}`} className="attention-row">
                  <Avatar name={a.name} platform={a.platform} size={32} />
                  <span className="grow min0 stack" style={{ gap: 0 }}>
                    <span className="truncate" style={{ fontWeight: 600 }}>{a.name}</span>
                    <span className="tiny muted">{PLATFORM_LABELS[a.platform]} message</span>
                  </span>
                  <span className={`badge ${new Date(a.last_inbound_at).getTime() + 86_400_000 - now < 4 * 3_600_000 ? 'badge-danger' : 'badge-warn'}`}>
                    {timeLeft(a.last_inbound_at, now)}
                  </span>
                </Link>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
