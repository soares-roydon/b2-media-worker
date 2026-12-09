export interface Env {
  S3_ENDPOINT?: string;
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY?: string;
  S3_SECRET_KEY?: string;
  CACHE_CONTROL_DEFAULT?: string;
  CORS_ALLOW_ORIGIN?: string;
  ALLOWED_PREFIXES?: string;
  DENIED_PREFIXES?: string;
}

export interface WorkerConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  cacheControlDefault: string;
  corsAllowOrigin: string;
  allowedPrefixes: string[];
  deniedPrefixes: string[];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function normalizeEndpoint(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) {
    throw new ConfigError('Missing required S3_ENDPOINT configuration');
  }

  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new ConfigError('Invalid S3_ENDPOINT URL');
  }

  return parsed.toString().replace(/\/+$/, '');
}

export function inferRegionFromEndpoint(endpoint: string): string {
  const host = new URL(endpoint).hostname.toLowerCase();
  const b2Match = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(host);
  if (b2Match?.[1]) {
    return b2Match[1];
  }
  const awsMatch = /^s3\.([a-z0-9-]+)\.amazonaws\.com$/.exec(host);
  if (awsMatch?.[1]) {
    return awsMatch[1];
  }
  return 'us-east-1';
}

function parsePrefixList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().replace(/^\/+/, ''))
    .filter((entry) => entry.length > 0);
}

/**
 * Loads and validates Backblaze B2 S3 worker configuration from environment bindings.
 */
export function loadConfig(env: Env): WorkerConfig {
  const endpoint = normalizeEndpoint(env.S3_ENDPOINT);
  const bucket = env.S3_BUCKET?.trim() ?? '';
  if (!bucket) {
    throw new ConfigError('Missing required S3_BUCKET configuration');
  }

  const accessKey = env.S3_ACCESS_KEY?.trim() ?? '';
  const secretKey = env.S3_SECRET_KEY?.trim() ?? '';
  if (!accessKey || !secretKey) {
    throw new ConfigError('Missing required S3_ACCESS_KEY or S3_SECRET_KEY secret');
  }

  const explicitRegion = env.S3_REGION?.trim();
  const region = explicitRegion && explicitRegion.length > 0
    ? explicitRegion
    : inferRegionFromEndpoint(endpoint);

  return {
    endpoint,
    region,
    bucket,
    accessKey,
    secretKey,
    cacheControlDefault: env.CACHE_CONTROL_DEFAULT?.trim() ?? 'public, max-age=3600',
    corsAllowOrigin: env.CORS_ALLOW_ORIGIN?.trim() || '*',
    allowedPrefixes: parsePrefixList(env.ALLOWED_PREFIXES),
    deniedPrefixes: parsePrefixList(env.DENIED_PREFIXES),
  };
}
