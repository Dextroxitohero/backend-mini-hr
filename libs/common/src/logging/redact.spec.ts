import { MAX_ITEMS, REDACTED, isSensitiveKey, redact } from './redact';
import { MAX_STRING_LENGTH } from './redact-text';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzaW50In0.c2ludGV0aWNv';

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
    'credentials',
    'biometricTemplate',
    'biometria',
    'datosBiometricos',
    'signature',
    'webhookSignature',
    'svix-id',
    'svix-timestamp',
    'svix-signature',
    'curp',
    'CURP',
    'employeeCurp',
    'curp_hash',
    'rfc',
    'RFCEmisor',
    'receptorRFC',
    'nss',
    'numero_nss',
    'clabe',
    'cuentaClabe',
    'otp',
    'totp',
    'smsOtp',
    'OTP_CODE',
    'sentryDsn',
    'SENTRY_DSN',
  ])('considera sensible la clave %p', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
  });

  it.each([
    'email',
    'tenantId',
    'status',
    'path',
    'requestId',
    'business',
    'footprint',
    'resourceType',
    'rootPath',
    'snapshotPath',
    'recurPayment',
    'transSize',
    'perfCounter',
    'recordsNumber',
    'code',
    'design',
  ])('no considera sensible %p', (key) => {
    expect(isSensitiveKey(key)).toBe(false);
  });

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

  it('redacta el valor de cualquier tipo bajo una clave sensible', () => {
    expect(
      redact({ nss: 123, biometricData: [1, 2], curp: null, rfc: { a: 1 } }),
    ).toEqual({
      nss: REDACTED,
      biometricData: REDACTED,
      curp: REDACTED,
      rfc: REDACTED,
    });
  });

  it('redacta code solo directamente dentro de un objeto de autenticación', () => {
    expect(
      redact({
        code: 'NOT_FOUND',
        auth: { code: '123456', method: 'sms', error: { code: 'EXPIRED' } },
        userMfa: [{ Code: '654321' }],
        author: { code: 'A-1' },
      }),
    ).toEqual({
      code: 'NOT_FOUND',
      auth: { code: REDACTED, method: 'sms', error: { code: 'EXPIRED' } },
      userMfa: [{ Code: REDACTED }],
      author: { code: 'A-1' },
    });
  });

  it('redacta credenciales en textos, arreglos y nombres de clave', () => {
    const input = {
      note: `usa ${JWT} aquí`,
      rawHeaders: ['x-auth', 'Bearer abc123', ['v1,c2ludGV0aWNvLXNpbnQ=']],
      [`k ${JWT}`]: 1,
    };
    const before = structuredClone(input);
    expect(redact(input)).toEqual({
      note: `usa ${REDACTED} aquí`,
      rawHeaders: ['x-auth', `Bearer ${REDACTED}`, [REDACTED]],
      [`k ${REDACTED}`]: 1,
    });
    expect(input).toEqual(before);
  });

  it('redacta message y stack de un error, su cause y los de AggregateError', () => {
    const root = new Error(`raíz ${JWT}`);
    const middle = new Error('medio Bearer abc123', { cause: root });
    const top = new AggregateError(
      [new Error(`uno ${JWT}`), { password: 'p4ss' }, 'Bearer abc123'],
      'varios',
      { cause: middle },
    );
    const out = redact(top);
    expect(out).toMatchObject({
      name: 'AggregateError',
      message: 'varios',
      cause: {
        message: `medio Bearer ${REDACTED}`,
        cause: { message: `raíz ${REDACTED}` },
      },
      errors: [
        { message: `uno ${REDACTED}` },
        { password: REDACTED },
        `Bearer ${REDACTED}`,
      ],
    });
    const text = JSON.stringify(out);
    expect(text).toContain('redact.spec.ts'); // El stack sigue presente.
    expect(text).not.toMatch(/eyJ|abc123|p4ss/);
    expect(top.cause).toBe(middle);
    expect(root.message).toContain(JWT);
  });

  it('un error sin cause no añade campos; una cause de texto se redacta', () => {
    expect(Object.keys(redact(new Error('x')) as object)).toEqual([
      'name',
      'message',
      'stack',
    ]);
    expect(redact(new Error('x', { cause: 'Bearer abc123' }))).toMatchObject({
      cause: `Bearer ${REDACTED}`,
    });
  });

  it('acota por profundidad una cadena de cause larga o circular', () => {
    let chain = new Error('e0');
    for (let i = 1; i < 50; i += 1)
      chain = new Error(`e${i}`, { cause: chain });
    const text = JSON.stringify(redact(chain));
    expect(text).toContain('"message":"e44"');
    expect(text).not.toContain('"message":"e43"');
    expect(text).toContain('[MaxDepth]');

    const loop = new Error('bucle');
    loop.cause = loop;
    expect(redact(loop)).toMatchObject({ cause: '[Circular]' });
  });

  it('acota elementos por arreglo y claves por objeto', () => {
    const full = Array.from({ length: MAX_ITEMS }, (_, i) => i);
    expect(redact(full)).toEqual(full);
    const list = redact([...full, 'x', 'y']) as unknown[];
    expect(list).toHaveLength(MAX_ITEMS + 1);
    expect(list.at(-1)).toBe('[truncado: 2 elementos]');

    const exact = Object.fromEntries(full.map((i) => [`k${i}`, i]));
    expect(redact(exact)).toEqual(exact);
    const big = redact({ ...exact, x: 1, y: 2, z: 3 }) as object;
    expect(Object.keys(big)).toHaveLength(MAX_ITEMS + 1);
    expect(big).toMatchObject({ k99: 99, '[truncado]': '3 claves' });
    expect(big).not.toHaveProperty('x');
  });

  it('acota cada texto', () => {
    const { s } = redact({ s: 'a'.repeat(MAX_STRING_LENGTH + 5) }) as {
      s: string;
    };
    expect(s).toBe(`${'a'.repeat(MAX_STRING_LENGTH)}…[truncado: 5 caracteres]`);
  });

  it('redacta el resultado de toJSON y no deja funciones en la copia', () => {
    class Dto {
      toJSON() {
        return { token: 't-sint', note: 'Bearer abc123' };
      }
    }
    const own = { toJSON: () => ({ password: 'p4ss' }) };
    const self = {
      a: 1,
      toJSON() {
        return this;
      },
    };
    expect(redact([new Dto(), own, self, () => 1, Symbol('s')])).toEqual([
      { token: REDACTED, note: `Bearer ${REDACTED}` },
      { password: REDACTED },
      { a: 1, toJSON: undefined },
      undefined,
      undefined,
    ]);
  });

  it('no registra el contenido de binarios', () => {
    expect(redact({ data: Buffer.from('huella') })).toEqual({
      data: '[Binary: 6 bytes]',
    });
  });

  it('una clave __proto__ no altera el prototipo de la copia', () => {
    const out = redact(JSON.parse('{"__proto__":{"a":1}}')) as object;
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(['__proto__']);
  });
});
