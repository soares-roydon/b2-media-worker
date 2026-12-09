import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config.js';
import { handleRequest, type CacheLike, type ExecutionContextLike } from '../src/handler.js';

const baseEnv: Env = {
  S3_ENDPOINT: 's3.eu-central-003.backblazeb2.com',
  S3_REGION: 'eu-central-003',
  S3_BUCKET: 'travelbuddy-media',
  S3_ACCESS_KEY: 'test-key-id',
  S3_SECRET_KEY: 'test-secret-key',
  CACHE_CONTROL_DEFAULT: 'public, max-age=3600',
  CORS_ALLOW_ORIGIN: '*',
};

function createTestCache() {
  const store = new Map<string, Response>();
  const cache: CacheLike = {
    async match(req) {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
      store.set(key, res.clone());
    },
  };
  return { store, cache };
}

function createTestCtx(): { ctx: ExecutionContextLike; flush: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(promise) {
        pending.push(promise);
      },
    },
    async flush() {
      await Promise.all(pending);
    },
  };
}

describe('handleRequest', () => {
  it('returns 200 JSON on GET /', async () => {
    const { ctx } = createTestCtx();
    const res = await handleRequest(
      new Request('https://cdn.example.com/'),
      baseEnv,
      ctx,
      { cache: null },
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('handles OPTIONS preflight and rejects non-read methods with 405', async () => {
    const { ctx } = createTestCtx();

    const opt = await handleRequest(
      new Request('https://cdn.example.com/photos/1/thumb.webp', { method: 'OPTIONS' }),
      baseEnv,
      ctx,
      { cache: null },
    );
    expect(opt.status).toBe(204);
    expect(opt.headers.get('access-control-allow-origin')).toBe('*');

    const post = await handleRequest(
      new Request('https://cdn.example.com/photos/1/thumb.webp', { method: 'POST' }),
      baseEnv,
      ctx,
      { cache: null },
    );
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD, OPTIONS');
  });

  it('returns 500 without leaking secrets when required env vars are missing', async () => {
    const { ctx } = createTestCtx();
    const res = await handleRequest(
      new Request('https://cdn.example.com/photos/1/thumb.webp'),
      { ...baseEnv, S3_SECRET_KEY: '' },
      ctx,
      { cache: null },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'server_misconfigured' });
  });

  it('fetches from B2 with SigV4, strips internal headers, and populates edge cache', async () => {
    const { cache, store } = createTestCache();
    const { ctx, flush } = createTestCtx();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(
        'https://s3.eu-central-003.backblazeb2.com/travelbuddy-media/photos/abc/medium.webp',
      );
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=test-key-id\//);

      return new Response('webp-bytes', {
        status: 200,
        headers: {
          'content-type': 'image/webp',
          'cache-control': 'public, max-age=31536000, immutable',
          etag: '"etag-1"',
          'x-amz-request-id': 'internal-id',
          'x-bz-file-id': 'bz-internal-id',
          'set-cookie': 'bad=1',
        },
      });
    });

    const res1 = await handleRequest(
      new Request('https://cdn.example.com/photos/abc/medium.webp'),
      baseEnv,
      ctx,
      { fetchFn: fetchMock, cache },
    );
    await flush();

    expect(res1.status).toBe(200);
    expect(await res1.text()).toBe('webp-bytes');
    expect(res1.headers.get('content-type')).toBe('image/webp');
    expect(res1.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(res1.headers.get('x-amz-request-id')).toBeNull();
    expect(res1.headers.get('x-bz-file-id')).toBeNull();
    expect(res1.headers.get('set-cookie')).toBeNull();
    expect(store.size).toBe(1);

    // Second request should hit edge cache without calling fetch again
    const res2 = await handleRequest(
      new Request('https://cdn.example.com/photos/abc/medium.webp'),
      baseEnv,
      ctx,
      { fetchFn: fetchMock, cache },
    );
    expect(res2.status).toBe(200);
    expect(await res2.text()).toBe('webp-bytes');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // HEAD request on cached object returns empty body with headers from cache
    const headRes = await handleRequest(
      new Request('https://cdn.example.com/photos/abc/medium.webp', { method: 'HEAD' }),
      baseEnv,
      ctx,
      { fetchFn: fetchMock, cache },
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');
    expect(headRes.headers.get('etag')).toBe('"etag-1"');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('applies default Cache-Control when B2 omits it and supports any bucket key', async () => {
    const { cache } = createTestCache();
    const { ctx, flush } = createTestCtx();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(
        'https://s3.eu-central-003.backblazeb2.com/other-bucket/docs/manual.pdf',
      );
      return new Response('pdf-data', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    });

    const res = await handleRequest(
      new Request('https://cdn.example.com/docs/manual.pdf'),
      { ...baseEnv, S3_BUCKET: 'other-bucket' },
      ctx,
      { fetchFn: fetchMock, cache },
    );
    await flush();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it('passes through 206 Range responses without writing to full-object cache', async () => {
    const { cache, store } = createTestCache();
    const { ctx, flush } = createTestCtx();

    const fetchMock = vi.fn(async () => {
      return new Response('partial', {
        status: 206,
        headers: {
          'content-type': 'video/mp4',
          'content-range': 'bytes 0-6/100',
        },
      });
    });

    const res = await handleRequest(
      new Request('https://cdn.example.com/clips/intro.mp4', {
        headers: { range: 'bytes=0-6' },
      }),
      baseEnv,
      ctx,
      { fetchFn: fetchMock, cache },
    );
    await flush();

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-6/100');
    expect(store.size).toBe(0);
  });

  it('sanitizes upstream 404 and 403/500 XML errors', async () => {
    const { ctx } = createTestCtx();

    const notFoundRes = await handleRequest(
      new Request('https://cdn.example.com/missing.webp'),
      baseEnv,
      ctx,
      {
        cache: null,
        fetchFn: async () => new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 }),
      },
    );
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toEqual({ error: 'not_found' });

    const forbiddenRes = await handleRequest(
      new Request('https://cdn.example.com/secret.webp'),
      baseEnv,
      ctx,
      {
        cache: null,
        fetchFn: async () =>
          new Response('<Error><Code>InvalidAccessKeyId</Code></Error>', { status: 403 }),
      },
    );
    expect(forbiddenRes.status).toBe(502);
    expect(await forbiddenRes.json()).toEqual({ error: 'upstream_error' });
  });
});
