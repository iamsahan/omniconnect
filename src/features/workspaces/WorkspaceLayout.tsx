import { createContext, useContext } from 'react';
import { Link, NavLink, Navigate, Outlet, useParams } from 'react-router-dom';
import { Icon, LogoMark, type IconName } from '../../components/Icon';
import { ThemeSwitch } from '../../components/ThemeSwitch';
import { supabase } from '../../lib/supabase';
import { ROLE_LABELS, type WorkspaceRole } from '../../lib/types';
import { useAuth } from '../auth/AuthProvider';
import { useMyWorkspaces } from './WorkspacesPage';

interface WorkspaceContextValue {
  workspaceId: string;
  workspaceName: string;
  role: WorkspaceRole;
  userId: string;
  can: {
    manageChannels: boolean;
    manageMembers: boolean;
    sync: boolean;
    assignAny: boolean;
    resolveUncertain: boolean;
  };
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace must be used inside WorkspaceLayout');
  return value;
}

// UI permissions mirror the RLS/RPC rules; the server enforces them regardless.
function permissions(role: WorkspaceRole): WorkspaceContextValue['can'] {
  const manager = role === 'admin' || role === 'marketing';
  return {
    manageChannels: role === 'admin',
    manageMembers: role === 'admin',
    sync: manager,
    assignAny: manager,
    resolveUncertain: manager,
  };
}

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: 'overview', label: 'Overview', icon: 'overview' },
  { to: 'inbox', label: 'Inbox', icon: 'inbox' },
  { to: 'channels', label: 'Channels', icon: 'channels' },
  { to: 'members', label: 'Team', icon: 'team' },
];

export function WorkspaceLayout() {
  const { workspaceId } = useParams();
  const { session } = useAuth();
  const workspaces = useMyWorkspaces();

  if (workspaces.isLoading) return <div className="full-center muted">Loading workspace…</div>;
  const membership = workspaces.data?.find((m) => m.workspaces?.id === workspaceId);
  if (!membership || !workspaceId || !session) return <Navigate to="/" replace />;

  const value: WorkspaceContextValue = {
    workspaceId,
    workspaceName: membership.workspaces!.name,
    role: membership.role,
    userId: session.user.id,
    can: permissions(membership.role),
  };

  return (
    <WorkspaceContext.Provider value={value}>
      <div className="shell">
        <aside className="sidebar">
          <Link to="/" className="brand"><LogoMark size={24} /> OmniConnect</Link>
          <div className="workspace-card">
            <Link to="/" className="truncate" style={{ fontWeight: 600 }} title="Switch workspace">{value.workspaceName}</Link>
            <span className="tiny muted">{ROLE_LABELS[value.role]}</span>
          </div>
          <nav className="nav" aria-label="Workspace">
            {NAV.map((item) => (
              <NavLink key={item.to} to={item.to}>
                <Icon name={item.icon} size={17} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="sidebar-footer">
            <div className="tiny muted truncate user-email" title={session.user.email}>{session.user.email}</div>
            <div className="row between">
              <ThemeSwitch />
              <button className="btn btn-ghost btn-sm" onClick={() => supabase.auth.signOut()} title="Sign out" aria-label="Sign out">
                <Icon name="logout" size={15} />
              </button>
            </div>
          </div>
        </aside>
        <main className="main">
          <Outlet />
        </main>
      </div>
    </WorkspaceContext.Provider>
  );
}
