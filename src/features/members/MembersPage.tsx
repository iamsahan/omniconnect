import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Avatar } from '../../components/Brand';
import { Icon } from '../../components/Icon';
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
        <div>
          <h1>Team</h1>
          <p>Roles decide what each person can see and do. The database enforces them, not just this screen.</p>
        </div>
      </header>

      <div className="stack-lg">
        {error && <div className="notice notice-error"><Icon name="alert" size={15} /> {error}</div>}

        <div className="panel">
          <table className="table">
            <thead>
              <tr>
                <th>Member</th>
                <th style={{ width: 190 }}>Role</th>
                {can.manageMembers && <th style={{ width: 100 }} aria-label="Actions" />}
              </tr>
            </thead>
            <tbody>
              {members.data?.map((m) => (
                <tr key={m.user_id}>
                  <td>
                    <div className="row">
                      <Avatar name={m.display_name || m.email || '?'} size={30} />
                      <div className="min0">
                        <div className="truncate" style={{ fontWeight: 550 }}>
                          {m.display_name || m.email}
                          {m.user_id === userId && <span className="muted" style={{ fontWeight: 400 }}> (you)</span>}
                        </div>
                        <div className="tiny muted truncate">{m.email}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    {can.manageMembers ? (
                      <select
                        className="select-sm"
                        aria-label={`Role for ${m.email}`}
                        value={m.role}
                        onChange={(e) => setMember.mutate({ email: m.email, role: e.target.value as WorkspaceRole })}
                      >
                        {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                      </select>
                    ) : (
                      <span className="badge">{ROLE_LABELS[m.role]}</span>
                    )}
                  </td>
                  {can.manageMembers && (
                    <td className="right">
                      <button
                        className="btn btn-danger btn-sm"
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
        </div>

        {can.manageMembers && (
          <section>
            <div className="section-title"><h2>Add a member</h2></div>
            <form className="panel card-body" onSubmit={submit}>
              <div className="inline-form">
                <label className="field grow">
                  <span>Email</span>
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" required />
                </label>
                <label className="field">
                  <span>Role</span>
                  <select value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                  </select>
                </label>
                <button className="btn btn-primary" style={{ height: 36 }} disabled={setMember.isPending}>Add member</button>
              </div>
              <p className="tiny muted mt-8">{ROLE_LABELS[role]}: {ROLE_HELP[role]}. The person needs an OmniConnect account first.</p>
            </form>
          </section>
        )}
      </div>
    </div>
  );
}
