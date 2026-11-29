import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Avatar } from '../../components/Brand';
import { Icon, LogoMark } from '../../components/Icon';
import { ThemeSwitch } from '../../components/ThemeSwitch';
import { rpc } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { ROLE_LABELS, type WorkspaceRole } from '../../lib/types';
import { useAuth } from '../auth/AuthProvider';

interface MembershipRow {
  role: WorkspaceRole;
  workspaces: { id: string; name: string } | null;
}

export function useMyWorkspaces() {
  const { session } = useAuth();
  return useQuery({
    queryKey: ['my-workspaces', session?.user.id],
    enabled: Boolean(session),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('workspace_members')
        .select('role, workspaces(id, name)')
        .eq('user_id', session!.user.id)
        .order('created_at');
      if (error) throw error;
      return (data as unknown as MembershipRow[]).filter((m) => m.workspaces);
    },
  });
}

export function WorkspacesPage() {
  const { session } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspaces = useMyWorkspaces();
  const [name, setName] = useState('');

  const create = useMutation({
    mutationFn: (workspaceName: string) => rpc<string>('create_workspace', { p_name: workspaceName }),
    onSuccess: async (id) => {
      await queryClient.invalidateQueries({ queryKey: ['my-workspaces'] });
      navigate(`/w/${id}/channels`);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length >= 2) create.mutate(name.trim());
  }

  return (
    <main className="auth">
      <div className="auth-card" style={{ maxWidth: 460 }}>
        <div className="row between" style={{ marginBottom: 16 }}>
          <span className="brand"><LogoMark size={24} /> OmniConnect</span>
          <div className="row">
            <ThemeSwitch />
            <button className="btn btn-ghost btn-sm" onClick={() => supabase.auth.signOut()} title="Sign out">
              <Icon name="logout" size={14} /> Sign out
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-body">
            <h1>Workspaces</h1>
            <p className="muted small mt-8">Signed in as {session?.user.email}. Each workspace keeps its channels, conversations and team separate.</p>
          </div>

          {workspaces.isLoading && <p className="empty">Loading…</p>}
          {workspaces.error && <div className="notice notice-error" style={{ margin: '0 20px 20px' }}>Could not load workspaces.</div>}
          {workspaces.data && workspaces.data.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)' }}>
              {workspaces.data.map((m) => (
                <Link key={m.workspaces!.id} className="list-link" to={`/w/${m.workspaces!.id}/overview`}>
                  <Avatar name={m.workspaces!.name} size={32} />
                  <span className="grow truncate" style={{ fontWeight: 550 }}>{m.workspaces!.name}</span>
                  <span className="badge">{ROLE_LABELS[m.role]}</span>
                </Link>
              ))}
            </div>
          )}
          {workspaces.data?.length === 0 && (
            <p className="empty" style={{ borderTop: '1px solid var(--border)' }}>
              You are not in a workspace yet. Create one below, or ask an admin to add your email.
            </p>
          )}

          <form className="card-body inline-form" style={{ borderTop: '1px solid var(--border)' }} onSubmit={submit}>
            <label className="field grow">
              <span>New workspace</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Acme Retail" />
            </label>
            <button className="btn btn-primary" style={{ height: 36 }} disabled={create.isPending || name.trim().length < 2}>
              <Icon name="plus" size={14} /> Create
            </button>
          </form>
          {create.error && <div className="notice notice-error" style={{ margin: '0 20px 20px' }}>{create.error.message}</div>}
        </div>
      </div>
    </main>
  );
}
