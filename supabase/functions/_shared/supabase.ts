// Supabase clients and caller authorization for Edge Functions.

import { createClient, type SupabaseClient, type User } from 'npm:@supabase/supabase-js@2.119.2';
import { optionalEnv, requireEnv, supabaseUrl } from './config.ts';
import { forbidden, HttpError, unauthorized } from './http.ts';

export type WorkspaceRole = 'admin' | 'marketing' | 'support_agent' | 'analyst';

// Supabase now issues sb_secret_/sb_publishable_ keys; older projects use JWT keys.
function serviceKey(): string {
  const legacy = optionalEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  const keys = JSON.parse(requireEnv('SUPABASE_SECRET_KEYS')) as Record<string, string>;
  return keys.default ?? Object.values(keys)[0];
}

function publicKey(): string {
  const legacy = optionalEnv('SUPABASE_ANON_KEY');
  if (legacy) return legacy;
  const keys = JSON.parse(requireEnv('SUPABASE_PUBLISHABLE_KEYS')) as Record<string, string>;
  return keys.default ?? Object.values(keys)[0];
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

let admin: SupabaseClient | undefined;

/** service_role client: bypasses RLS. Only used after the caller has been authorized. */
export function adminClient(): SupabaseClient {
  admin ??= createClient(supabaseUrl(), serviceKey(), clientOptions);
  return admin;
}

/** Client acting as the caller, so RLS and auth.uid() apply inside RPCs. */
export function userClient(request: Request): SupabaseClient {
  return createClient(supabaseUrl(), publicKey(), {
    ...clientOptions,
    global: { headers: { Authorization: request.headers.get('Authorization') ?? '' } },
  });
}

export async function requireUser(request: Request): Promise<User> {
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) throw unauthorized();
  const { data, error } = await adminClient().auth.getUser(token);
  if (error || !data.user) throw unauthorized('Your session has expired. Sign in again.');
  return data.user;
}

export async function requireRole(
  userId: string,
  workspaceId: unknown,
  roles: WorkspaceRole[],
): Promise<WorkspaceRole> {
  if (typeof workspaceId !== 'string' || !/^[0-9a-f-]{36}$/i.test(workspaceId)) {
    throw new HttpError(400, 'invalid_workspace', 'Choose a workspace first.');
  }
  const { data, error } = await adminClient()
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`Membership lookup failed: ${error.message}`);
  if (!data) throw forbidden('You are not a member of this workspace.');
  if (!roles.includes(data.role)) throw forbidden();
  return data.role;
}

/** Throws on a Supabase error and returns data. */
export function unwrap<T>(result: { data: T; error: { message: string } | null }, context: string): T {
  if (result.error) throw new Error(`${context}: ${result.error.message}`);
  return result.data;
}

const RPC_ERRORS: Record<string, [number, string]> = {
  not_authenticated: [401, 'Sign in to continue.'],
  forbidden: [403, 'Your role does not allow this action.'],
  conversation_not_found: [404, 'Conversation not found.'],
  operation_conflict: [409, 'This operation ID belongs to a different reply.'],
  channel_disconnected: [409, 'This channel is disconnected. Reconnect it before replying.'],
  invalid_body: [400, 'Write a reply or attach a file (up to 4096 characters).'],
  invalid_attachment: [400, 'That file does not belong to this conversation. Attach it again.'],
  reply_window_closed: [
    409,
    'The 24-hour customer service window has closed. The customer must message you first (or use an approved template).',
  ],
};

/** Maps errors raised by SQL functions to user-facing HTTP errors. */
export function rpcError(error: { message: string }): Error {
  const mapped = RPC_ERRORS[error.message];
  return mapped ? new HttpError(mapped[0], error.message, mapped[1]) : new Error(`RPC failed: ${error.message}`);
}
