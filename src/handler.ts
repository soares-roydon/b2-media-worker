import { ConfigError, loadConfig, type Env, type WorkerConfig } from './config.js';
import { parseObjectKey } from './path.js';
import { signS3Request } from './sigv4.js';

const SAFE_RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'etag',
  'last-modified',
  'content-disposition',
  'content-encoding',
  'cache-control',
  'expires',
] as const;

export interface CacheLike {
  match(request: RequestInfo | URL): Promise<Response | undefined>;
  put(request: RequestInfo | URL, response: Response): Promise<void>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface HandlerDeps {
  fetchFn?: typeof fetch;
  cache?: CacheLike | null;
  now?: () => Date;
}

function applyCorsHeaders(headers: Headers, corsAllowOrigin: string): void {
  headers.set('access-control-allow-origin', corsAllowOrigin);
  headers.set('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  headers.set('access-control-expose-headers', 'Content-Length, Content-Range, ETag');
}

function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsAllowOrigin = '*',
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  applyCorsHeaders(headers, corsAllowOrigin);
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function buildSanitizedResponse(
  upstream: Response,
  method: 'GET' | 'HEAD',
  config: WorkerConfig,
): Response {
  const headers = new Headers();

  for (const name of SAFE_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }

  if (upstream.status === 200 && !headers.has('cache-control') && config.cacheControlDefault) {
    headers.set('cache-control', config.cacheControlDefault);
  }

  headers.set('x-content-type-options', 'nosniff');
  applyCorsHeaders(headers, config.corsAllowOrigin);

  return new Response(method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}

function isCacheableResponse(response: Response): boolean {
  if (response.status !== 200) return false;
  const cacheControl = response.headers.get('cache-control')?.toLowerCase() ?? '';
  return !cacheControl.includes('no-store') && !cacheControl.includes('private');
}

function buildCacheKey(requestUrl: URL): Request {
  // Include query string so ?v=... acts as a cache-busting key without altering the B2 object key.
  return new Request(requestUrl.toString(), { method: 'GET' });
}

/**
 * Handles incoming CDN requests by verifying paths, checking Cloudflare edge cache,
 * and proxying authorized SigV4-signed requests to a private Backblaze B2 S3 bucket.
 */
export async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContextLike,
  deps: HandlerDeps = {},
): Promise<Response> {
  let config: WorkerConfig;
  try {
    config = loadConfig(env);
  } catch (err) {
    const message = err instanceof ConfigError ? err.message : 'Invalid worker configuration';
    console.error(message);
    return jsonResponse({ error: 'server_misconfigured' }, 500);
  }

  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    const headers = new Headers({
      'access-control-max-age': '86400',
      'access-control-allow-headers': 'Range, If-None-Match, If-Modified-Since',
    });
    applyCorsHeaders(headers, config.corsAllowOrigin);
    return new Response(null, { status: 204, headers });
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse(
      { error: 'method_not_allowed' },
      405,
      config.corsAllowOrigin,
      { allow: 'GET, HEAD, OPTIONS' },
    );
  }

  const requestUrl = new URL(request.url);
  const parsed = parseObjectKey(
    requestUrl.pathname,
    config.allowedPrefixes,
    config.deniedPrefixes,
  );

  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status, config.corsAllowOrigin);
  }

  if (parsed.isRoot) {
    return jsonResponse({ status: 'ok' }, 200, config.corsAllowOrigin);
  }

  const cache = deps.cache === undefined
    ? ((globalThis as unknown as { caches?: { default?: CacheLike } }).caches?.default ?? null)
    : deps.cache;
  const hasRange = request.headers.has('range');
  const isConditional = request.headers.has('if-none-match') || request.headers.has('if-modified-since');
  const cacheKey = buildCacheKey(requestUrl);

  if (cache && !hasRange && !isConditional) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      if (method === 'HEAD') {
        return new Response(null, { status: cached.status, headers: cached.headers });
      }
      return cached;
    }
  }

  const signed = await signS3Request({
    method,
    endpoint: config.endpoint,
    region: config.region,
    bucket: config.bucket,
    key: parsed.key,
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    now: deps.now?.(),
    forwardHeaders: request.headers,
  });

  const fetchFn = deps.fetchFn ?? fetch;
  let upstream: Response;
  try {
    upstream = await fetchFn(signed.url, {
      method,
      headers: signed.headers,
    });
  } catch (err) {
    console.error('Upstream B2 fetch failed:', err instanceof Error ? err.message : String(err));
    return jsonResponse({ error: 'upstream_unreachable' }, 502, config.corsAllowOrigin);
  }

  if (upstream.status === 200 || upstream.status === 206 || upstream.status === 304) {
    const response = buildSanitizedResponse(upstream, method, config);

    if (cache && method === 'GET' && !hasRange && isCacheableResponse(response)) {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    return response;
  }

  if (upstream.status === 404) {
    return jsonResponse({ error: 'not_found' }, 404, config.corsAllowOrigin);
  }

  if (upstream.status === 412 || upstream.status === 416) {
    return jsonResponse({ error: 'precondition_or_range_failed' }, upstream.status, config.corsAllowOrigin);
  }

  console.error(`Upstream B2 responded with status ${upstream.status} for key "${parsed.key}"`);
  return jsonResponse({ error: 'upstream_error' }, 502, config.corsAllowOrigin);
}
