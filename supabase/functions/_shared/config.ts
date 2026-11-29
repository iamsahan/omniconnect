// Server configuration. Read lazily so a missing optional secret only fails the feature that needs it.

import type { KeyRing } from './crypto.ts';
import { GraphClient, type OAuthAppConfig } from './graph.ts';

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export const optionalEnv = (name: string): string | undefined => Deno.env.get(name) || undefined;

export const supabaseUrl = () => requireEnv('SUPABASE_URL');
export const appUrl = () => requireEnv('APP_URL').replace(/\/+$/, '');
export const graphVersion = () => optionalEnv('META_GRAPH_VERSION') ?? 'v26.0';

export function metaApp(): OAuthAppConfig {
  return { appId: requireEnv('META_APP_ID'), appSecret: requireEnv('META_APP_SECRET'), version: graphVersion() };
}

export function graph(): GraphClient {
  return new GraphClient({ version: graphVersion(), appSecret: requireEnv('META_APP_SECRET') });
}

/** Exact redirect URI registered under Facebook Login > Valid OAuth Redirect URIs. */
export const oauthCallbackUrl = () => `${supabaseUrl()}/functions/v1/channel-oauth-callback`;

/** Scopes per channel, overridable via env (Messenger send scope is pages_messaging). */
export function channelScopes(platform: 'facebook' | 'instagram'): string[] {
  const defaults = {
    facebook: [
      'pages_show_list',
      'pages_read_engagement',
      'pages_read_user_content',
      'pages_manage_posts',
      'pages_manage_engagement',
      'pages_manage_metadata',
      'pages_messaging',
      'business_management',
    ],
    instagram: [
      'instagram_basic',
      'instagram_manage_comments',
      'instagram_manage_messages',
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_metadata',
      'business_management',
    ],
  };
  const override = optionalEnv(platform === 'facebook' ? 'META_FACEBOOK_SCOPES' : 'META_INSTAGRAM_SCOPES');
  return override ? override.split(',').map((s) => s.trim()).filter(Boolean) : defaults[platform];
}

/** TOKEN_ENCRYPTION_KEYS = {"1": "<base64 32 bytes>"}; older versions stay for decryption. */
export function keyRing(): KeyRing {
  const raw = requireEnv('TOKEN_ENCRYPTION_KEYS');
  let parsed: Record<string, string>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('TOKEN_ENCRYPTION_KEYS must be a JSON object of version -> base64 key');
  }
  const keys: Record<number, string> = {};
  for (const [version, key] of Object.entries(parsed)) keys[Number(version)] = key;
  return { currentVersion: Number(optionalEnv('TOKEN_ENCRYPTION_KEY_VERSION') ?? '1'), keys };
}
