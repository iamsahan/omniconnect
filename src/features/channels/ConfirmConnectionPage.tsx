import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { callFunction } from '../../lib/api';
import { PlatformIcon } from '../../components/Brand';
import { Icon } from '../../components/Icon';
import type { Platform } from '../../lib/types';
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
      <div className="page stack-lg">
        <div className="notice notice-error"><Icon name="alert" size={15} /> {pending.error?.message ?? 'This request is no longer available.'}</div>
        <div><Link to={`/w/${workspaceId}/channels`} className="btn btn-secondary">Back to channels</Link></div>
      </div>
    );
  }

  const { platform, assets, grantedScopes } = pending.data;
  return (
    <div className="page" style={{ maxWidth: 680 }}>
      <header className="page-header">
        <div>
          <h1>Choose {platform === 'instagram' ? 'Instagram accounts' : 'Facebook Pages'}</h1>
          <p>Meta shared these with OmniConnect. Select the ones this workspace can read and reply for. Nothing is connected until you confirm.</p>
        </div>
      </header>

      <div className="panel">
        <div className="panel-header">
          <label className="row small" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={selected.length === assets.length && assets.length > 0}
              onChange={() => setSelected(selected.length === assets.length ? [] : assets.map((a) => a.id))}
            />
            Select all
          </label>
          <span className="tiny muted">{selected.length} of {assets.length} selected</span>
        </div>
        {assets.map((asset) => (
          <label key={asset.id} className="panel-row" style={{ cursor: 'pointer' }}>
            <input type="checkbox" checked={selected.includes(asset.id)} onChange={() => toggle(asset.id)} />
            <PlatformIcon platform={platform} />
            <span className="grow min0 stack">
              <span className="truncate" style={{ fontWeight: 600 }}>{asset.name}</span>
              <span className="tiny muted">{asset.pageName ? `Linked Page: ${asset.pageName} · ` : ''}ID {asset.id}</span>
            </span>
          </label>
        ))}
      </div>

      <details className="small mt-16">
        <summary className="muted" style={{ cursor: 'pointer' }}>Permissions granted ({grantedScopes.length})</summary>
        <p className="tiny muted mt-8">{grantedScopes.join(', ') || 'None reported'}</p>
      </details>

      {confirm.error && <div className="notice notice-error mt-16"><Icon name="alert" size={15} /> {confirm.error.message}</div>}
      <div className="row mt-16">
        <button className="btn btn-primary" disabled={selected.length === 0 || confirm.isPending} onClick={() => confirm.mutate()}>
          {confirm.isPending ? 'Connecting…' : `Connect ${selected.length || ''} selected`}
        </button>
        <Link to={`/w/${workspaceId}/channels`} className="btn btn-ghost">Cancel</Link>
      </div>
    </div>
  );
}
