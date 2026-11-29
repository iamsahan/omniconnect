// Runtime-neutral crypto helpers (Web Crypto only), shared by Edge Functions and unit tests.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** Cryptographically random URL-safe token (default 256 bits). */
export function randomToken(byteLength = 32): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(value: string | Uint8Array): Promise<string> {
  const data = typeof value === 'string' ? encoder.encode(value) : value;
  return toHex(await crypto.subtle.digest('SHA-256', data as BufferSource));
}

function hmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [usage]);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await hmacKey(secret, 'sign');
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

/** Constant-time string comparison (length is not secret). */
export function timingSafeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/** Verifies X-Hub-Signature-256 over the raw body bytes (constant-time). */
export async function verifyMetaSignature(
  rawBody: Uint8Array,
  header: string | null,
  appSecret: string,
): Promise<boolean> {
  if (!header || !header.startsWith('sha256=')) return false;
  const hex = header.slice('sha256='.length);
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const key = await hmacKey(appSecret, 'verify');
  return crypto.subtle.verify('HMAC', key, fromHex(hex.toLowerCase()) as BufferSource, rawBody as BufferSource);
}

/** appsecret_proof required by "Require App Secret" apps: HMAC-SHA256(access_token, app_secret). */
export function appSecretProof(accessToken: string, appSecret: string): Promise<string> {
  return hmacSha256Hex(appSecret, accessToken);
}

// Token encryption: AES-256-GCM, ciphertext bound to its row via associated data.

export interface KeyRing {
  currentVersion: number;
  keys: Record<number, string>; // version -> base64 32-byte key
}

const keyCache = new Map<string, CryptoKey>();

async function aesKey(base64Key: string): Promise<CryptoKey> {
  const cached = keyCache.get(base64Key);
  if (cached) return cached;
  const raw = fromBase64Url(base64Key.trim());
  if (raw.length !== 32) throw new Error('Encryption key must be 32 bytes (base64)');
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  keyCache.set(base64Key, key);
  return key;
}

export async function encryptSecret(plaintext: string, associatedData: string, ring: KeyRing): Promise<string> {
  const version = ring.currentVersion;
  const keyMaterial = ring.keys[version];
  if (!keyMaterial) throw new Error(`Missing encryption key version ${version}`);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(associatedData) },
    await aesKey(keyMaterial),
    encoder.encode(plaintext),
  );
  return `v${version}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`;
}

export async function decryptSecret(envelope: string, associatedData: string, ring: KeyRing): Promise<string> {
  const match = /^v(\d+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(envelope);
  if (!match) throw new Error('Malformed encrypted secret');
  const keyMaterial = ring.keys[Number(match[1])];
  if (!keyMaterial) throw new Error(`Missing encryption key version ${match[1]}`);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(match[2]) as BufferSource, additionalData: encoder.encode(associatedData) },
    await aesKey(keyMaterial),
    fromBase64Url(match[3]) as BufferSource,
  );
  return decoder.decode(plaintext);
}

// Meta signed_request (data deletion callback).

export interface SignedRequestPayload {
  user_id: string;
  algorithm: string;
  issued_at?: number;
  [key: string]: unknown;
}

export async function parseSignedRequest(signedRequest: string, appSecret: string): Promise<SignedRequestPayload | null> {
  const [encodedSig, encodedPayload] = signedRequest.split('.', 2);
  if (!encodedSig || !encodedPayload) return null;
  const expected = toBase64Url(fromHex(await hmacSha256Hex(appSecret, encodedPayload)));
  if (!timingSafeEqual(encodedSig, expected)) return null;
  try {
    const payload = JSON.parse(decoder.decode(fromBase64Url(encodedPayload))) as SignedRequestPayload;
    if (payload.algorithm?.toUpperCase() !== 'HMAC-SHA256' || typeof payload.user_id !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}
