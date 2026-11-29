import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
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
    <main className="page-center">
      <div className="card narrow">
        <div className="row spread">
          <div className="brand">OmniConnect</div>
          <button className="link small" onClick={() => supabase.auth.signOut()}>Sign out</button>
        </div>
        <h1>Your workspaces</h1>
        <p className="muted small">Signed in as {session?.user.email}. Each workspace keeps its channels, conversations and team separate.</p>

        {workspaces.isLoading && <p className="muted">Loading…</p>}
        {workspaces.error && <p className="alert alert-error">Could not load workspaces.</p>}
        {workspaces.data && workspaces.data.length > 0 && (
          <ul className="list">
            {workspaces.data.map((m) => (
              <li key={m.workspaces!.id}>
                <Link className="list-link" to={`/w/${m.workspaces!.id}/inbox`}>
                  <span>{m.workspaces!.name}</span>
                  <span className="badge">{ROLE_LABELS[m.role]}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {workspaces.data?.length === 0 && (
          <p className="muted small">You are not in a workspace yet. Create one, or ask an admin to add your email.</p>
        )}

        <form className="inline-form" onSubmit={submit}>
          <label className="field grow">
            <span>New workspace name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Acme Retail" />
          </label>
          <button className="btn btn-primary" disabled={create.isPending || name.trim().length < 2}>Create</button>
        </form>
        {create.error && <p className="alert alert-error">{create.error.message}</p>}
      </div>
    </main>
  );
}
