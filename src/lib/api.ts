import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Calls an Edge Function with the user's session and turns error bodies into ApiError.
export async function callFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (!error) return data as T;

  if (error instanceof FunctionsHttpError) {
    const response = error.context as Response;
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
      status?: string;
    };
    // Partial outcomes (failed send) still carry a status the caller needs.
    throw new ApiError(
      payload.error?.message ?? 'Request failed.',
      payload.error?.code ?? 'request_failed',
      response.status,
      payload as Record<string, unknown>,
    );
  }
  throw new ApiError('Network error. Check your connection and try again.', 'network_error', 0);
}

// Maps Postgres RPC error messages (raised by our SQL functions) to friendly text.
const RPC_MESSAGES: Record<string, string> = {
  forbidden: 'Your role does not allow this action.',
  last_admin: 'A workspace needs at least one admin.',
  user_not_registered: 'Ask this person to create an account first, then add them.',
  invalid_assignee: 'Analysts cannot be assigned conversations.',
  invalid_workspace_name: 'Workspace names must be 2 to 80 characters.',
  operation_not_uncertain: 'This reply was already resolved.',
  invalid_status: 'That status is not available.',
  conversation_not_found: 'This conversation no longer exists or you lost access to it.',
};

export function rpcMessage(error: { message: string }): string {
  return RPC_MESSAGES[error.message] ?? error.message;
}

// Database functions raise short codes (e.g. "last_admin"); keep the code for titles and a readable message.
export async function rpc<T = void>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new ApiError(rpcMessage(error), /^[a-z_]+$/.test(error.message) ? error.message : 'rpc_error', 400);
  return data as T;
}
