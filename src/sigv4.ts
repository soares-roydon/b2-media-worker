const encoder = new TextEncoder();
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';
const FORWARDED_REQUEST_HEADERS = ['range', 'if-none-match', 'if-modified-since'] as const;

export interface SignS3RequestParams {
  method: 'GET' | 'HEAD';
  endpoint: string;
  region: string;
  bucket: string;
  key: string;
  accessKey: string;
  secretKey: string;
  now?: Date;
  forwardHeaders?: Headers;
}

export interface SignedS3Request {
  url: string;
  headers: Headers;
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i += 1) {
    out += view[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return toHex(digest);
}

async function hmacSha256(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyBytes as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
  return new Uint8Array(sig);
}

/**
 * RFC 3986 URI encoding required by AWS SigV4 canonical URI rules.
 */
export function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function encodeS3Path(bucket: string, key: string): string {
  const cleanKey = key.replace(/^\/+/, '');
  const encodedBucket = encodeRfc3986(bucket);
  const encodedKey = cleanKey.split('/').map(encodeRfc3986).join('/');
  return `/${encodedBucket}/${encodedKey}`;
}

export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

/**
 * Signs an S3-compatible path-style GET or HEAD request using AWS SigV4 via Web Crypto.
 */
export async function signS3Request(params: SignS3RequestParams): Promise<SignedS3Request> {
  const baseEndpoint = params.endpoint.replace(/\/+$/, '');
  const encodedPath = encodeS3Path(params.bucket, params.key);
  const url = new URL(`${baseEndpoint}${encodedPath}`);
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());

  // Only host and x-amz-* headers are signed so conditional/range headers pass through cleanly.
  const canonicalHeaders =
    `host:${url.host}\n` +
    `x-amz-content-sha256:${UNSIGNED_PAYLOAD}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    params.method,
    url.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join('\n');

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const canonicalRequestHash = await sha256Hex(canonicalRequest);
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    canonicalRequestHash,
  ].join('\n');

  const kDate = await hmacSha256(encoder.encode(`AWS4${params.secretKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, params.region);
  const kService = await hmacSha256(kRegion, 's3');
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  const authorization =
    `AWS4-HMAC-SHA256 Credential=${params.accessKey}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers = new Headers();
  headers.set('x-amz-content-sha256', UNSIGNED_PAYLOAD);
  headers.set('x-amz-date', amzDate);
  headers.set('authorization', authorization);

  if (params.forwardHeaders) {
    for (const headerName of FORWARDED_REQUEST_HEADERS) {
      const value = params.forwardHeaders.get(headerName);
      if (value) {
        headers.set(headerName, value);
      }
    }
  }

  return {
    url: url.toString(),
    headers,
  };
}
