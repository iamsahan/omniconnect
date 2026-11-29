import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { callFunction } from '../../lib/api';
import { PLATFORM_LABELS, type Platform } from '../../lib/types';
import { useWorkspace } from '../workspaces/WorkspaceLayout';

interface PendingAsset {
  id: string;
  name: string;
  pageId: string;
  pageName?: string;
  tasks: string[];
}

interface Pending {
  platform: Platform;
  assets: PendingAsset[];
  grantedScopes: string[];
  expiresAt: string;
}

// Explicit confirmation step: nothing is connected until the admin picks assets here.
export function ConfirmConnectionPage() {
  const { pendingId } = useParams();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);

  const pending = useQuery({
    queryKey: ['pending', pendingId],
    retry: false,
    queryFn: () => callFunction<Pending>('channel-connect', { action: 'get_pending', workspaceId, pendingId }),
  });

  const confirm = useMutation({
    mutationFn: () =>
      callFunction<{ connected: { id: string }[] }>('channel-connect', { action: 'confirm', workspaceId, pendingId, assetIds: selected }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['accounts', workspaceId] });
      // Backfill recent comments and threads in the background.
      for (const account of result.connected) {
        callFunction('channel-sync', { workspaceId, accountId: account.id }).catch(() => undefined);
      }
      navigate(`/w/${workspaceId}/channels?connected=${result.connected.length}`, { replace: true });
    },
  });

  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  if (pending.isLoading) return <div className="page muted">Loading the accounts Meta shared…</div>;
  if (pending.error || !pending.data) {
    return (
      <div className="page">
        <p className="alert alert-error">{pending.error?.message ?? 'This request is no longer available.'}</p>
        <Link to={`/w/${workspaceId}/channels`} className="btn btn-secondary">Back to channels</Link>
      </div>
    );
  }

  const { platform, assets, grantedScopes } = pending.data;
  return (
    <div className="page narrow-page">
      <h1>Confirm {PLATFORM_LABELS[platform]} accounts</h1>
      <p className="muted small">
        Meta shared these {platform === 'instagram' ? 'Instagram professional accounts' : 'Pages'} with OmniConnect. Choose which ones
        this workspace may read and reply for.
      </p>

      <ul className="list">
        {assets.map((asset) => (
          <li key={asset.id}>
            <label className="check-row">
              <input type="checkbox" checked={selected.includes(asset.id)} onChange={() => toggle(asset.id)} />
              <span className="grow">
                <strong>{asset.name}</strong>
                <span className="tiny muted block">
                  {asset.pageName ? `Linked Page: ${asset.pageName} · ` : ''}ID {asset.id}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>

      <details className="small">
        <summary>Permissions granted ({grantedScopes.length})</summary>
        <p className="tiny muted">{grantedScopes.join(', ') || 'None reported'}</p>
      </details>

      {confirm.error && <p className="alert alert-error">{confirm.error.message}</p>}
      <div className="row gap">
        <button className="btn btn-primary" disabled={selected.length === 0 || confirm.isPending} onClick={() => confirm.mutate()}>
          {confirm.isPending ? 'Connecting…' : `Connect ${selected.length || ''} selected`}
        </button>
        <Link to={`/w/${workspaceId}/channels`} className="btn btn-secondary">Cancel</Link>
      </div>
    </div>
  );
}
