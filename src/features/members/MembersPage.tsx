import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { rpc } from '../../lib/api';
import { ROLE_LABELS, type WorkspaceRole } from '../../lib/types';
import { useMembers } from '../inbox/hooks';
import { useWorkspace } from '../workspaces/WorkspaceLayout';

const ROLE_HELP: Record<WorkspaceRole, string> = {
  admin: 'Everything, including channels and team',
  marketing: 'All conversations, reply, assign',
  support_agent: 'Unassigned and own conversations',
  analyst: 'Read-only',
};

const ROLES = Object.keys(ROLE_LABELS) as WorkspaceRole[];

export function MembersPage() {
  const { workspaceId, userId, can } = useWorkspace();
  const members = useMembers(workspaceId);
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<WorkspaceRole>('support_agent');
  const [error, setError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['members', workspaceId] });
  const onError = (e: Error) => setError(e.message);

  const setMember = useMutation({
    mutationFn: (input: { email: string; role: WorkspaceRole }) =>
      rpc('set_workspace_member', { p_workspace_id: workspaceId, p_email: input.email, p_role: input.role }),
    onSuccess: () => {
      setEmail('');
      setError(null);
      refresh();
    },
    onError,
  });

  const remove = useMutation({
    mutationFn: (memberId: string) => rpc('remove_workspace_member', { p_workspace_id: workspaceId, p_user_id: memberId }),
    onSuccess: refresh,
    onError,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (email.includes('@')) setMember.mutate({ email: email.trim(), role });
  }

  return (
    <div className="page">
      <header className="page-header">
        <h1>Team</h1>
      </header>

      <table className="table">
        <thead>
          <tr>
            <th>Member</th>
            <th>Role</th>
            {can.manageMembers && <th aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {members.data?.map((m) => (
            <tr key={m.user_id}>
              <td>
                <div>{m.display_name || m.email}</div>
                <div className="tiny muted">{m.email}{m.user_id === userId ? ' (you)' : ''}</div>
              </td>
              <td>
                {can.manageMembers ? (
                  <select
                    aria-label={`Role for ${m.email}`}
                    value={m.role}
                    onChange={(e) => setMember.mutate({ email: m.email, role: e.target.value as WorkspaceRole })}
                  >
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                ) : (
                  ROLE_LABELS[m.role]
                )}
              </td>
              {can.manageMembers && (
                <td className="right">
                  <button
                    className="btn btn-danger btn-small"
                    onClick={() => window.confirm(`Remove ${m.email} from this workspace?`) && remove.mutate(m.user_id)}
                  >
                    Remove
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {error && <p className="alert alert-error">{error}</p>}

      {can.manageMembers && (
        <form className="card top-gap" onSubmit={submit}>
          <h2>Add a member</h2>
          <p className="small muted">They must already have an OmniConnect account.</p>
          <div className="inline-form">
            <label className="field grow">
              <span>Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label className="field">
              <span>Role</span>
              <select value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
                {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
              </select>
            </label>
            <button className="btn btn-primary" disabled={setMember.isPending}>Add</button>
          </div>
          <p className="tiny muted">{ROLE_LABELS[role]}: {ROLE_HELP[role]}.</p>
        </form>
      )}
    </div>
  );
}
