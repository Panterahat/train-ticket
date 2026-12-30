import { describe, expect, it, vi } from 'vitest';
import {
  type MinimalStorageReader,
  parseJwtExpiryMs,
  readSessionFromStorage,
  sanitizeStorageValue,
} from '../src/utils/sessionValidator';

function makeMockJwt(payload: Record<string, unknown>): string {
  const encode = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature123`;
}

function createMapStorage(entries: Record<string, string>): MinimalStorageReader {
  return {
    getItem(key: string): string | null {
      return Object.prototype.hasOwnProperty.call(entries, key) ? (entries[key] ?? null) : null;
    },
  };
}

describe('Session Validator', () => {
  const NOW = 1_800_000_000_000;

  it('sanitizes quoted strings, nested JSON wrappers, invalid literals, and CRLF header injection attempts', () => {
    expect(sanitizeStorageValue(null)).toBeNull();
    expect(sanitizeStorageValue('   ')).toBeNull();
    expect(sanitizeStorageValue('null')).toBeNull();
    expect(sanitizeStorageValue('"undefined"')).toBeNull();
    expect(sanitizeStorageValue('"my-clean-token"')).toBe('my-clean-token');
    expect(sanitizeStorageValue('{"token":"nested-jwt-123"}')).toBe('nested-jwt-123');
    expect(sanitizeStorageValue('{"other":123}')).toBeNull();
    expect(sanitizeStorageValue('{malformed-json}')).toBeNull();
    expect(sanitizeStorageValue('token-with\r\ninjected-header: evil')).toBeNull();
    expect(sanitizeStorageValue('token-with\0null-byte')).toBeNull();
  });

  it('parses valid JWT exp claims and safely returns null for opaque or malformed tokens', () => {
    const validJwt = makeMockJwt({ sub: 'user-1', exp: 1_800_003_600 });
    expect(parseJwtExpiryMs(validJwt)).toBe(1_800_003_600_000);
    expect(parseJwtExpiryMs(`Bearer ${validJwt}`)).toBe(1_800_003_600_000);

    expect(parseJwtExpiryMs('opaque-token-without-dots')).toBeNull();
    expect(parseJwtExpiryMs('a.!!!not-base64!!!.c')).toBeNull();
    expect(parseJwtExpiryMs(`a.${Buffer.from('not-json').toString('base64url')}.c`)).toBeNull();
    expect(parseJwtExpiryMs(makeMockJwt({ sub: 'no-exp' }))).toBeNull();
    expect(parseJwtExpiryMs(makeMockJwt({ exp: -50 }))).toBeNull();

    const originalAtob = globalThis.atob;
    vi.stubGlobal('atob', undefined);
    expect(parseJwtExpiryMs(validJwt)).toBeNull();
    vi.stubGlobal('atob', originalAtob);
  });

  it('reads a valid live session across primary and fallback storage keys', () => {
    const futureJwt = makeMockJwt({ exp: Math.floor((NOW + 600_000) / 1000) });
    const storage = createMapStorage({
      token: `"Bearer ${futureJwt}"`,
      ssdk: '"device-key-abc"',
      uudid: 'device-uudid-999',
    });

    const res = readSessionFromStorage(storage, NOW);
    expect(res.connected).toBe(true);
    expect(res.reason).toBe('OK');
    expect(res.session).toEqual({
      token: futureJwt,
      deviceKey: 'device-key-abc',
      deviceId: 'device-uudid-999',
      expiresAt: Math.floor((NOW + 600_000) / 1000) * 1000,
    });
  });

  it('rejects missing tokens, Bearer-only empty tokens, expired JWTs, missing device headers, and throwing storage', () => {
    expect(readSessionFromStorage(null, NOW)).toEqual({
      connected: false,
      session: null,
      reason: 'SCRIPT_ERROR',
    });

    expect(readSessionFromStorage(createMapStorage({}), NOW).reason).toBe('MISSING_TOKEN');
    expect(readSessionFromStorage(createMapStorage({ token: 'Bearer   ' }), NOW).reason).toBe(
      'MISSING_TOKEN',
    );

    const expiredJwt = makeMockJwt({ exp: Math.floor((NOW - 1_000) / 1000) });
    expect(
      readSessionFromStorage(
        createMapStorage({
          token: expiredJwt,
          'x-device-key': 'k',
          'x-device-id': 'id',
        }),
        NOW,
      ).reason,
    ).toBe('EXPIRED_TOKEN');

    const validJwt = makeMockJwt({ exp: Math.floor((NOW + 60_000) / 1000) });
    expect(
      readSessionFromStorage(createMapStorage({ token: validJwt, 'x-device-key': 'only-key' }), NOW)
        .reason,
    ).toBe('MISSING_DEVICE_HEADERS');

    const throwingStorage: MinimalStorageReader = {
      getItem() {
        throw new Error('SecurityError: storage blocked');
      },
    };
    expect(readSessionFromStorage(throwingStorage, NOW).reason).toBe('SCRIPT_ERROR');
  });
});
