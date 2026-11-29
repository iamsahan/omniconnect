import { describe, expect, it } from 'vitest';
import { classifyGraphError, GraphClient, GraphError } from '../../supabase/functions/_shared/graph';

const client = (impl: () => Promise<Response>) =>
  new GraphClient({ version: 'v26.0', appSecret: 'secret', fetch: impl as unknown as typeof fetch, timeoutMs: 1000 });

const jsonResponse = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

describe('classifyGraphError', () => {
  it('maps token errors to auth', () => {
    expect(classifyGraphError(400, { error: { code: 190 } }, true).kind).toBe('auth');
  });
  it('maps throttling to rate_limit', () => {
    expect(classifyGraphError(400, { error: { code: 613 } }, true).kind).toBe('rate_limit');
    expect(classifyGraphError(429, {}, false).kind).toBe('rate_limit');
  });
  it('treats 5xx on writes as ambiguous, but on reads as rejected', () => {
    expect(classifyGraphError(503, {}, true).kind).toBe('ambiguous');
    expect(classifyGraphError(503, {}, false).kind).toBe('rejected');
  });
  it('treats validation errors as rejected', () => {
    expect(classifyGraphError(400, { error: { code: 100 } }, true).kind).toBe('rejected');
  });
});

describe('GraphClient', () => {
  it('adds appsecret_proof and returns JSON', async () => {
    let calledUrl = '';
    const graph = client((async (url: URL) => {
      calledUrl = url.toString();
      return jsonResponse(200, { id: '1' });
    }) as never);
    expect(await graph.get('me', 'token')).toEqual({ id: '1' });
    expect(calledUrl).toMatch(/\/v26\.0\/me\?appsecret_proof=[0-9a-f]{64}$/);
  });

  it('marks a timed-out POST as ambiguous so it is never auto-resent', async () => {
    const graph = client(() => Promise.reject(new DOMException('timeout', 'TimeoutError')));
    const error = await graph.post('123/messages', 'token', {}).catch((e) => e);
    expect(error).toBeInstanceOf(GraphError);
    expect(error.kind).toBe('ambiguous');
  });

  it('marks a failed GET as rejected', async () => {
    const graph = client(() => Promise.reject(new Error('network down')));
    const error = await graph.get('me', 'token').catch((e) => e);
    expect(error.kind).toBe('rejected');
  });
});
