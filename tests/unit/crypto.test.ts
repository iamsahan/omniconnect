import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  parseSignedRequest,
  timingSafeEqual,
  toBase64Url,
  verifyMetaSignature,
} from '../../supabase/functions/_shared/crypto';

const SECRET = 'test-app-secret';
const enc = new TextEncoder();
const sign = (body: string) => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');

describe('verifyMetaSignature', () => {
  const body = '{"object":"page","entry":[{"id":"1"}]}';

  it('accepts a valid signature over the raw body', async () => {
    expect(await verifyMetaSignature(enc.encode(body), sign(body), SECRET)).toBe(true);
  });

  it('rejects a body that was re-serialized or altered', async () => {
    const reformatted = JSON.stringify(JSON.parse(body), null, 2);
    expect(await verifyMetaSignature(enc.encode(reformatted), sign(body), SECRET)).toBe(false);
  });

  it('rejects missing, malformed and wrong-secret signatures', async () => {
    expect(await verifyMetaSignature(enc.encode(body), null, SECRET)).toBe(false);
    expect(await verifyMetaSignature(enc.encode(body), 'sha1=abc', SECRET)).toBe(false);
    expect(await verifyMetaSignature(enc.encode(body), 'sha256=zz', SECRET)).toBe(false);
    expect(await verifyMetaSignature(enc.encode(body), sign(body), 'other-secret')).toBe(false);
  });
});

describe('token encryption', () => {
  const ring = { currentVersion: 2, keys: { 1: randomBytes(32).toString('base64'), 2: randomBytes(32).toString('base64') } };

  it('round-trips and never stores plaintext', async () => {
    const envelope = await encryptSecret('EAAG-page-token', 'account-1', ring);
    expect(envelope.startsWith('v2.')).toBe(true);
    expect(envelope).not.toContain('EAAG');
    expect(await decryptSecret(envelope, 'account-1', ring)).toBe('EAAG-page-token');
  });

  it('fails when the ciphertext is moved to another row', async () => {
    const envelope = await encryptSecret('token', 'account-1', ring);
    await expect(decryptSecret(envelope, 'account-2', ring)).rejects.toThrow();
  });

  it('decrypts with an older key version after rotation', async () => {
    const old = await encryptSecret('token', 'a', { ...ring, currentVersion: 1 });
    expect(await decryptSecret(old, 'a', ring)).toBe('token');
  });
});

describe('parseSignedRequest', () => {
  const make = (payload: object, secret = SECRET) => {
    const encoded = toBase64Url(enc.encode(JSON.stringify(payload)));
    const sig = toBase64Url(createHmac('sha256', secret).update(encoded).digest());
    return `${sig}.${encoded}`;
  };

  it('returns the payload for a valid request', async () => {
    const parsed = await parseSignedRequest(make({ algorithm: 'HMAC-SHA256', user_id: '123' }), SECRET);
    expect(parsed?.user_id).toBe('123');
  });

  it('rejects a forged request', async () => {
    expect(await parseSignedRequest(make({ algorithm: 'HMAC-SHA256', user_id: '123' }, 'attacker'), SECRET)).toBeNull();
  });
});

it('timingSafeEqual compares correctly', () => {
  expect(timingSafeEqual('abc', 'abc')).toBe(true);
  expect(timingSafeEqual('abc', 'abd')).toBe(false);
  expect(timingSafeEqual('abc', 'abcd')).toBe(false);
});
