import { describe, expect, it } from 'vitest';
import { parseObjectKey } from '../src/path.js';

describe('parseObjectKey', () => {
  it('identifies root path', () => {
    expect(parseObjectKey('/', [], [])).toEqual({ ok: true, isRoot: true });
    expect(parseObjectKey('', [], [])).toEqual({ ok: true, isRoot: true });
  });

  it('decodes valid nested keys', () => {
    expect(parseObjectKey('/photos/uuid-1/medium.webp', [], [])).toEqual({
      ok: true,
      isRoot: false,
      key: 'photos/uuid-1/medium.webp',
    });
    expect(parseObjectKey('/folder/my%20photo.png', [], [])).toEqual({
      ok: true,
      isRoot: false,
      key: 'folder/my photo.png',
    });
  });

  it('rejects traversal, backslashes, null bytes, empty segments, and malformed encoding', () => {
    for (const bad of [
      '/../secret',
      '/photos/%2e%2e/secret',
      '/photos/./file.webp',
      '/photos//file.webp',
      '/photos/a%2Fb',
      '/photos\\file',
      '/photos/file%00.webp',
      '/photos/%E0%A4%A',
    ]) {
      expect(parseObjectKey(bad, [], [])).toEqual({
        ok: false,
        status: 400,
        error: 'invalid_path',
      });
    }
  });

  it('enforces allowedPrefixes and deniedPrefixes when configured', () => {
    expect(parseObjectKey('/uploads/raw/abc', [], ['uploads/raw/'])).toEqual({
      ok: false,
      status: 403,
      error: 'forbidden',
    });
    expect(parseObjectKey('/photos/abc/thumb.webp', ['photos/', 'avatars/'], [])).toEqual({
      ok: true,
      isRoot: false,
      key: 'photos/abc/thumb.webp',
    });
    expect(parseObjectKey('/other/file.txt', ['photos/', 'avatars/'], [])).toEqual({
      ok: false,
      status: 403,
      error: 'forbidden',
    });
  });
});
