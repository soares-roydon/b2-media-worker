export type ParseKeyResult =
  | { ok: true; isRoot: true }
  | { ok: true; isRoot: false; key: string }
  | { ok: false; status: 400 | 403; error: string };

/**
 * Decodes, sanitizes, and authorizes a request pathname against optional key prefix rules.
 */
export function parseObjectKey(
  pathname: string,
  allowedPrefixes: string[],
  deniedPrefixes: string[],
): ParseKeyResult {
  if (pathname === '/' || pathname === '') {
    return { ok: true, isRoot: true };
  }

  if (pathname.includes('\\') || pathname.includes('\0')) {
    return { ok: false, status: 400, error: 'invalid_path' };
  }

  const trimmed = pathname.replace(/^\/+/, '');
  if (!trimmed) {
    return { ok: true, isRoot: true };
  }

  const rawSegments = trimmed.split('/');
  const decodedSegments: string[] = [];

  for (const rawSeg of rawSegments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return { ok: false, status: 400, error: 'invalid_path' };
    }

    if (
      decoded.length === 0 ||
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('\0')
    ) {
      return { ok: false, status: 400, error: 'invalid_path' };
    }

    decodedSegments.push(decoded);
  }

  const key = decodedSegments.join('/');

  if (deniedPrefixes.some((prefix) => key.startsWith(prefix))) {
    return { ok: false, status: 403, error: 'forbidden' };
  }

  if (allowedPrefixes.length > 0 && !allowedPrefixes.some((prefix) => key.startsWith(prefix))) {
    return { ok: false, status: 403, error: 'forbidden' };
  }

  return { ok: true, isRoot: false, key };
}
