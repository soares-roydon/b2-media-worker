import { describe, expect, it } from 'vitest';
import { encodeRfc3986, encodeS3Path, signS3Request } from '../src/sigv4.js';

describe('sigv4', () => {
  it('encodes RFC 3986 characters strictly', () => {
    expect(encodeRfc3986("hello world!(test)*'")).toBe('hello%20world%21%28test%29%2A%27');
    expect(encodeS3Path('my-bucket', 'photos/a b/c(1).webp')).toBe(
      '/my-bucket/photos/a%20b/c%281%29.webp',
    );
  });

  it('produces the exact AWS SigV4 authorization header for a known vector', async () => {
    const signed = await signS3Request({
      method: 'GET',
      endpoint: 'https://s3.eu-central-003.backblazeb2.com',
      region: 'eu-central-003',
      bucket: 'travelbuddy-media',
      key: 'photos/1234/medium.webp',
      accessKey: 'test-access-key',
      secretKey: 'test-secret-key',
      now: new Date('2026-12-09T06:00:00.000Z'),
    });

    expect(signed.url).toBe(
      'https://s3.eu-central-003.backblazeb2.com/travelbuddy-media/photos/1234/medium.webp',
    );
    expect(signed.headers.get('x-amz-date')).toBe('20261209T060000Z');
    expect(signed.headers.get('x-amz-content-sha256')).toBe('UNSIGNED-PAYLOAD');
    expect(signed.headers.get('authorization')).toBe(
      'AWS4-HMAC-SHA256 Credential=test-access-key/20261209/eu-central-003/s3/aws4_request, ' +
        'SignedHeaders=host;x-amz-content-sha256;x-amz-date, ' +
        'Signature=9d58886c924ab5e269203754dc7f1dd0e7c37fbffbf088fb7d096b68b87964c0',
    );
  });

  it('forwards safe Range and conditional headers without signing them', async () => {
    const forward = new Headers({
      range: 'bytes=0-1023',
      'if-none-match': '"abc123"',
      cookie: 'session=secret',
    });

    const signed = await signS3Request({
      method: 'HEAD',
      endpoint: 'https://s3.eu-central-003.backblazeb2.com',
      region: 'eu-central-003',
      bucket: 'my-bucket',
      key: 'videos/clip.mp4',
      accessKey: 'ak',
      secretKey: 'sk',
      now: new Date('2026-12-09T06:00:00.000Z'),
      forwardHeaders: forward,
    });

    expect(signed.headers.get('range')).toBe('bytes=0-1023');
    expect(signed.headers.get('if-none-match')).toBe('"abc123"');
    expect(signed.headers.get('cookie')).toBeNull();
  });
});
