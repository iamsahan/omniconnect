// HTTP plumbing: CORS allow-list, typed errors, structured logs and a request wrapper.

import { optionalEnv } from './config.ts';

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const badRequest = (code: string, message: string) => new HttpError(400, code, message);
export const unauthorized = (message = 'Sign in to continue.') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Your role does not allow this action.') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new HttpError(404, 'not_found', message);
export const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new HttpError(409, code, message, details);

type LogLevel = 'info' | 'warn' | 'error';

/** One JSON line per event. Never pass tokens, secrets or message bodies here. */
export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ level, event, at: new Date().toISOString(), ...fields });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function allowedOrigins(): string[] {
  return (optionalEnv('ALLOWED_ORIGINS') ?? optionalEnv('APP_URL') ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin') ?? '';
  const allowed = allowedOrigins();
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0] ?? '',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

export function json(request: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function readJson<T>(request: Request, maxBytes = 64 * 1024): Promise<T> {
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'payload_too_large', 'Request body is too large.');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest('invalid_json', 'Request body must be valid JSON.');
  }
}

/** JSON handler wrapper: CORS, method check, error mapping, structured logs. */
export function jsonHandler(name: string, handler: (request: Request, requestId: string) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    if (request.method !== 'POST') return json(request, { error: { code: 'method_not_allowed' } }, 405);

    const requestId = crypto.randomUUID();
    const started = Date.now();
    try {
      const response = await handler(request, requestId);
      log('info', `${name}.ok`, { requestId, status: response.status, ms: Date.now() - started });
      return response;
    } catch (error) {
      if (error instanceof HttpError) {
        log('warn', `${name}.rejected`, { requestId, status: error.status, code: error.code });
        return json(request, { error: { code: error.code, message: error.message, ...error.details }, requestId }, error.status);
      }
      // Meta Graph errors are actionable for admins (permissions, wrong IDs), so pass their message through.
      if (error instanceof Error && error.name === 'GraphError') {
        const graphError = error as Error & { kind?: string; code?: number };
        log('warn', `${name}.meta_error`, { requestId, kind: graphError.kind, code: graphError.code, error: error.message });
        return json(
          request,
          { error: { code: `meta_${graphError.kind ?? 'error'}`, message: `Meta returned an error: ${error.message}` }, requestId },
          502,
        );
      }
      log('error', `${name}.failed`, { requestId, error: error instanceof Error ? error.message : String(error) });
      return json(request, { error: { code: 'internal_error', message: 'Something went wrong. Try again.' }, requestId }, 500);
    }
  };
}
