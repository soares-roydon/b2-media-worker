import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  inferRegionFromEndpoint,
  loadConfig,
  normalizeEndpoint,
} from '../src/config.js';

describe('config', () => {
  it('normalizes endpoints with or without https scheme and trailing slash', () => {
    expect(normalizeEndpoint('s3.eu-central-003.backblazeb2.com/')).toBe(
      'https://s3.eu-central-003.backblazeb2.com',
    );
    expect(normalizeEndpoint('https://s3.us-west-004.backblazeb2.com/')).toBe(
      'https://s3.us-west-004.backblazeb2.com',
    );
    expect(() => normalizeEndpoint('')).toThrow(ConfigError);
  });

  it('infers region from Backblaze B2 S3 endpoints when S3_REGION is omitted', () => {
    expect(inferRegionFromEndpoint('https://s3.eu-central-003.backblazeb2.com')).toBe(
      'eu-central-003',
    );
    expect(inferRegionFromEndpoint('https://custom.s3.example.com')).toBe('us-east-1');
  });

  it('loads valid config and parses prefix lists', () => {
    const cfg = loadConfig({
      S3_ENDPOINT: 's3.eu-central-003.backblazeb2.com',
      S3_BUCKET: 'my-bucket',
      S3_ACCESS_KEY: 'key-id',
      S3_SECRET_KEY: 'app-key',
      ALLOWED_PREFIXES: '/photos/, avatars/ ',
      DENIED_PREFIXES: 'uploads/raw/',
    });

    expect(cfg.endpoint).toBe('https://s3.eu-central-003.backblazeb2.com');
    expect(cfg.region).toBe('eu-central-003');
    expect(cfg.bucket).toBe('my-bucket');
    expect(cfg.allowedPrefixes).toEqual(['photos/', 'avatars/']);
    expect(cfg.deniedPrefixes).toEqual(['uploads/raw/']);
  });
});
