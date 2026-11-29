import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import { AuthCallbackPage } from './features/auth/AuthCallbackPage';
import { AuthProvider, RequireAuth } from './features/auth/AuthProvider';
import { LoginPage } from './features/auth/LoginPage';
import { ChannelsPage } from './features/channels/ChannelsPage';
import { ConfirmConnectionPage } from './features/channels/ConfirmConnectionPage';
import { InboxPage } from './features/inbox/InboxPage';
import { OverviewPage } from './features/overview/OverviewPage';
import { MembersPage } from './features/members/MembersPage';
import { WorkspaceLayout } from './features/workspaces/WorkspaceLayout';
import { WorkspacesPage } from './features/workspaces/WorkspacesPage';
import { Toaster } from './components/Toaster';
import { toastError } from './lib/errors';
import { ConnectErrorPage, DataDeletionPage, NotFoundPage, PrivacyPage, TermsPage } from './pages/PublicPages';
import '@fontsource-variable/noto-sans';
import '@fontsource-variable/plus-jakarta-sans';
import './styles.css';

// Every failed action reports itself; a mutation opts out with meta: { silent: true } when it shows the error inline.
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 } },
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (!mutation.meta?.silent) toastError(error);
    },
  }),
});

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  { path: '/auth/callback', element: <AuthCallbackPage /> },
  { path: '/privacy', element: <PrivacyPage /> },
  { path: '/terms', element: <TermsPage /> },
  { path: '/data-deletion', element: <DataDeletionPage /> },
  { path: '/connect-error', element: <ConnectErrorPage /> },
  { path: '/', element: <RequireAuth><WorkspacesPage /></RequireAuth> },
  {
    path: '/w/:workspaceId',
    element: <RequireAuth><WorkspaceLayout /></RequireAuth>,
    children: [
      { index: true, element: <Navigate to="overview" replace /> },
      { path: 'overview', element: <OverviewPage /> },
      { path: 'inbox', element: <InboxPage /> },
      { path: 'inbox/:conversationId', element: <InboxPage /> },
      { path: 'channels', element: <ChannelsPage /> },
      { path: 'channels/confirm/:pendingId', element: <ConfirmConnectionPage /> },
      { path: 'members', element: <MembersPage /> },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <RouterProvider router={router} />
        <Toaster />
      </AuthProvider>
    </QueryClientProvider>
  </StrictMode>,
);
