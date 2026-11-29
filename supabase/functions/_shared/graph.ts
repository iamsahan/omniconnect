// Minimal Meta Graph API client with appsecret_proof, timeouts and error classification.

import { appSecretProof } from './crypto.ts';

/** rejected/auth/rate_limit = not performed; ambiguous = may have been performed (timeout, 5xx on write). */
export type GraphErrorKind = 'rejected' | 'auth' | 'rate_limit' | 'ambiguous';

export class GraphError extends Error {
  constructor(
    message: string,
    readonly kind: GraphErrorKind,
    readonly status: number,
    readonly code?: number,
    readonly subcode?: number,
  ) {
    super(message);
    this.name = 'GraphError';
  }
}

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80001, 80002, 80006, 80007, 130429, 131048, 131056]);
const AUTH_CODES = new Set([102, 190]);

interface MetaErrorBody {
  error?: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean };
}

export function classifyGraphError(status: number, body: MetaErrorBody, isWrite: boolean): GraphError {
  const error = body.error ?? {};
  const code = error.code;
  const message = error.message ?? `Graph API request failed with HTTP ${status}`;

  if (code !== undefined && AUTH_CODES.has(code)) return new GraphError(message, 'auth', status, code, error.error_subcode);
  if (status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) {
    return new GraphError(message, 'rate_limit', status, code, error.error_subcode);
  }
  // Server-side failure on a write: Meta may have processed it before failing.
  if (isWrite && (status >= 500 || error.is_transient === true || code === 1 || code === 2)) {
    return new GraphError(message, 'ambiguous', status, code, error.error_subcode);
  }
  return new GraphError(message, 'rejected', status, code, error.error_subcode);
}

export interface GraphClientOptions {
  version: string;
  appSecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
}

export class GraphClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly baseUrl: string;

  constructor(private readonly options: GraphClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.baseUrl = options.baseUrl ?? 'https://graph.facebook.com';
  }

  url(path: string): URL {
    return new URL(`${this.baseUrl}/${this.options.version}/${path.replace(/^\//, '')}`);
  }

  get<T>(path: string, accessToken: string, params: Record<string, string> = {}): Promise<T> {
    return this.request<T>('GET', path, accessToken, params);
  }

  post<T>(path: string, accessToken: string, body: unknown = {}): Promise<T> {
    return this.request<T>('POST', path, accessToken, {}, body);
  }

  delete<T>(path: string, accessToken: string): Promise<T> {
    return this.request<T>('DELETE', path, accessToken);
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    accessToken: string,
    params: Record<string, string> = {},
    body?: unknown,
  ): Promise<T> {
    const url = this.url(path);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    url.searchParams.set('appsecret_proof', await appSecretProof(accessToken, this.options.appSecret));

    const isWrite = method !== 'GET';
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      // We cannot know whether Meta received a write before the connection failed.
      const message = cause instanceof Error ? cause.message : 'Network error';
      throw new GraphError(`Graph API unreachable: ${message}`, isWrite ? 'ambiguous' : 'rejected', 0);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      if (response.ok && isWrite) throw new GraphError('Unreadable Graph API response', 'ambiguous', response.status);
      payload = {};
    }

    if (!response.ok || (payload as MetaErrorBody)?.error) {
      throw classifyGraphError(response.status, payload as MetaErrorBody, isWrite);
    }
    return payload as T;
  }
}

// OAuth token endpoint helpers (use client_secret, not appsecret_proof).

export interface TokenResponse {
  access_token: string;
  token_type?: string;
  expires_in?: number;
}

export interface OAuthAppConfig {
  appId: string;
  appSecret: string;
  version: string;
  fetch?: typeof fetch;
}

async function tokenRequest(config: OAuthAppConfig, params: Record<string, string>): Promise<TokenResponse> {
  const url = new URL(`https://graph.facebook.com/${config.version}/oauth/access_token`);
  url.search = new URLSearchParams({ client_id: config.appId, client_secret: config.appSecret, ...params }).toString();
  const response = await (config.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw classifyGraphError(response.status, body, false);
  return body as TokenResponse;
}

/** Authorization code -> short-lived user token. redirectUri must match the dialog exactly. */
export function exchangeCode(config: OAuthAppConfig, code: string, redirectUri?: string): Promise<TokenResponse> {
  return tokenRequest(config, { code, ...(redirectUri ? { redirect_uri: redirectUri } : {}) });
}

/** Short-lived (~1-2h) user token -> long-lived (~60 day) user token. */
export function exchangeForLongLivedToken(config: OAuthAppConfig, shortLivedToken: string): Promise<TokenResponse> {
  return tokenRequest(config, { grant_type: 'fb_exchange_token', fb_exchange_token: shortLivedToken });
}

export interface DebugTokenData {
  app_id: string;
  is_valid: boolean;
  user_id?: string;
  expires_at?: number; // 0 = never
  data_access_expires_at?: number;
  scopes?: string[];
  granular_scopes?: { scope: string; target_ids?: string[] }[];
}

/** Validates a token with an app access token so we never trust a token Meta did not issue to us. */
export async function debugToken(config: OAuthAppConfig, inputToken: string): Promise<DebugTokenData> {
  const url = new URL(`https://graph.facebook.com/${config.version}/debug_token`);
  url.search = new URLSearchParams({
    input_token: inputToken,
    access_token: `${config.appId}|${config.appSecret}`,
  }).toString();
  const response = await (config.fetch ?? fetch)(url, { signal: AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.data) throw classifyGraphError(response.status, body, false);
  const data = body.data as DebugTokenData;
  if (!data.is_valid || data.app_id !== config.appId) {
    throw new GraphError('Token is invalid or was issued to a different app', 'auth', 400);
  }
  return data;
}

export function expiresAtFromDebug(data: DebugTokenData): string | null {
  return data.expires_at && data.expires_at > 0 ? new Date(data.expires_at * 1000).toISOString() : null;
}
