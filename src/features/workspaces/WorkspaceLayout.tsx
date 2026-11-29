import { createContext, useContext } from 'react';
import { Link, NavLink, Navigate, Outlet, useParams } from 'react-router-dom';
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

export function WorkspaceLayout() {
  const { workspaceId } = useParams();
  const { session } = useAuth();
  const workspaces = useMyWorkspaces();

  if (workspaces.isLoading) return <div className="page-center muted">Loading workspace…</div>;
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
      <div className="app-shell">
        <aside className="sidebar">
          <Link to="/" className="brand">OmniConnect</Link>
          <div className="workspace-name" title={value.workspaceName}>{value.workspaceName}</div>
          <span className="badge">{ROLE_LABELS[value.role]}</span>
          <nav className="nav">
            <NavLink to="inbox">Inbox</NavLink>
            <NavLink to="channels">Channels</NavLink>
            <NavLink to="members">Team</NavLink>
          </nav>
          <div className="sidebar-footer">
            <div className="tiny muted ellipsis">{session.user.email}</div>
            <button className="link small" onClick={() => supabase.auth.signOut()}>Sign out</button>
          </div>
        </aside>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </WorkspaceContext.Provider>
  );
}
