import { ApiError } from './api';
import { toast } from './toast';

// Short titles per server error code; the description comes from the server message, which explains what to do.
const TITLES: Record<string, string> = {
  network_error: 'Connection problem',
  unauthorized: 'Session expired',
  not_authenticated: 'Session expired',
  forbidden: 'Permission denied',
  not_found: 'Not found',
  conversation_not_found: 'Conversation not found',
  account_not_found: 'Channel not found',
  reply_window_closed: 'Reply window closed',
  send_blocked: 'Reply on hold',
  channel_disconnected: 'Channel disconnected',
  reauth_required: 'Reconnect required',
  invalid_body: 'Nothing to send',
  invalid_attachment: 'Attachment problem',
  attachment_not_allowed: 'File not supported',
  upload_missing: 'Upload incomplete',
  confirmation_required: 'Confirmation needed',
  invalid_state: 'Connection request expired',
  already_confirmed: 'Already connected',
  no_assets_selected: 'Nothing selected',
  registration_failed: 'Number not registered',
  phone_not_in_waba: 'Number not in account',
  missing_assets: 'Signup not finished',
  last_admin: 'An admin is required',
  user_not_registered: 'No account for that email',
  invalid_assignee: 'Cannot assign',
  meta_auth: 'Meta authorization expired',
  meta_rate_limit: 'Meta is rate limiting',
  meta_rejected: 'Meta rejected the request',
  meta_ambiguous: 'Meta did not confirm',
  internal_error: 'Something went wrong',
  operation_not_uncertain: 'Already resolved',
  invalid_workspace_name: 'Check the workspace name',
};

const FALLBACK_DESCRIPTION: Record<string, string> = {
  network_error: 'Check your internet connection, then try again. Retrying a reply is safe and never sends twice.',
  unauthorized: 'Sign in again to continue.',
};

export interface DescribedError {
  title: string;
  description: string;
}

export function describeError(error: unknown): DescribedError {
  if (error instanceof ApiError) {
    const requestId = typeof error.body?.requestId === 'string' ? error.body.requestId.slice(0, 8) : null;
    const description = FALLBACK_DESCRIPTION[error.code] ?? error.message;
    return {
      title: TITLES[error.code] ?? (error.code.startsWith('meta_') ? 'Meta returned an error' : 'Request failed'),
      description: error.code === 'internal_error' && requestId ? `${description} Reference ${requestId}.` : description,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  // Database RPC errors arrive already translated by rpcMessage(); keep their text as the description.
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return { title: TITLES.network_error, description: FALLBACK_DESCRIPTION.network_error };
  }
  return { title: 'Something went wrong', description: message || 'Try again in a moment.' };
}

export function toastError(error: unknown): void {
  const { title, description } = describeError(error);
  toast.error(title, description);
}
