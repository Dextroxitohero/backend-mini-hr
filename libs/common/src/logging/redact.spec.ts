import { REDACTED, isSensitiveKey, redact } from './redact';

describe('redact', () => {
  it.each([
    'password',
    'newPassword',
    'clientSecret',
    'accessToken',
    'Authorization',
    'cookie',
    'set-cookie',
    'apiKey',
    'x-api-key',
    'otpCode',
    'DATABASE_URL',
    'redisUrl',
    'privateKey',
    'sessionId',
  ])('considera sensible la clave %p', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each(['email', 'tenantId', 'status', 'path', 'requestId'])(
    'no considera sensible %p',
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
    },
  );

  it('redacta en objetos anidados y arreglos sin mutar el original', () => {
    const input = {
      user: { email: 'a@b.test', password: 'p4ss' },
      headers: [{ authorization: 'Bearer abc' }],
      count: 2,
    };
    expect(redact(input)).toEqual({
      user: { email: 'a@b.test', password: REDACTED },
      headers: [{ authorization: REDACTED }],
      count: 2,
    });
    expect(input.user.password).toBe('p4ss');
  });

  it('soporta ciclos, profundidad, Date, BigInt y Error', () => {
    const cyclic: Record<string, unknown> = { name: 'x' };
    cyclic.self = cyclic;
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    const error = new Error('falló');

    expect(redact(cyclic)).toEqual({ name: 'x', self: '[Circular]' });
    expect(JSON.stringify(redact(deep))).toContain('[MaxDepth]');
    expect(redact(new Date(Date.UTC(2026, 0, 1)))).toBe(
      '2026-01-01T00:00:00.000Z',
    );
    expect(redact(10n)).toBe('10');
    expect(redact(error)).toMatchObject({ name: 'Error', message: 'falló' });
  });
});
