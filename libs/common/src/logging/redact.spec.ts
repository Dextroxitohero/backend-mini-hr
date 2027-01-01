import { inspect } from 'node:util';
import {
  LineBudget,
  MAX_ITEMS,
  REDACTED,
  isSensitiveKey,
  redact,
} from './redact';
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
    // M-1: sigla pegada a otra palabra, o todo en minúsculas.
    'TOTPCode',
    'SMSOTPCode',
    'EMAILOTPValue',
    'MXCURPValue',
    'OTPcode',
    'totpcode',
    'smsotpcode',
    'userotpcode',
    'employeecurphash',
    'userOTP2',
    'userotp2',
    // L-7
    'api.key',
    'api key',
    'private.key',
    'database.url',
    'redis.url',
    'pwd',
    'dbPwd',
    'accessKey',
    'access_key_id',
    'signingKey',
    'encryption-key',
    'clave',
    'nuevaClave',
    'claves',
    'claveacceso',
    'contraseña',
    'Contraseña'.normalize('NFD'),
    'contrasena',
    'huella',
    'huellaDactilar',
    'fingerprint',
    'deviceFingerprint',
    'biométrico',
    'DatosBiométricos',
    'biometrico',
    'pin',
    'PIN',
    'userPin',
    'pin_code',
    'PINCode',
    // H-9
    'nip',
    'NIP',
    'userNip',
    'nip_empleado',
    'nips',
    'pincode',
    'userpin',
    'pin2',
    'userPin2',
    'pins',
    'PINs',
    'contrasenia',
    'nuevaContrasenia',
    // FIX3, L-2
    'contrase%C3%B1a',
    'CONTRASE%C3%91A',
    'contrase%25C3%2591a',
    'contrase%D1a',
    'contrase\\u00d1a',
    'authorization_code',
    // H-6
    'employeecurpnumber',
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
    'FOOTPrint',
    'ROOTPath',
    'FOOTPRINT',
    'rootphash',
    'TRANSSize',
    'spinner',
    'mapping',
    'pinned',
    'snippet',
    'snippets',
    'codeSnippet',
    'spin',
    'pinning',
    'pinterest',
    'opinion',
    'turnip',
    'manipulation',
    'pinpoint',
    'shipping',
    'PINNED',
    'enclave',
    'autoclave',
    'secureEnclave',
    'accessLevel',
    'keyboard',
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

  // FIX3, L-2: cabeceras como nombre y valor alternos.
  it('redacta el valor que sigue a una cabecera sensible en rawHeaders', () => {
    const rawHeaders = [
      ...['Host', 'h.test', 'authorization', 'ApiKey abc9'],
      ...['Cookie', 'a=abc9', 'X-Auth-Token', 'abc9', 'apikey', 'abc9'],
      ...['Accept', 'authorization', 'Connection', 'close'],
    ];
    const clean = [
      ...['Host', 'h.test', 'authorization', REDACTED],
      ...['Cookie', REDACTED, 'X-Auth-Token', REDACTED, 'apikey', REDACTED],
      ...['Accept', 'authorization', 'Connection', 'close'],
    ];
    expect(redact({ req: { rawHeaders } })).toEqual({
      req: { rawHeaders: clean },
    });
    for (const key of [
      'headers',
      'raw_headers',
      'responseHeaders',
      'rawTrailers',
    ]) {
      expect(redact({ [key]: rawHeaders })).toEqual({ [key]: clean });
    }
    expect(rawHeaders[3]).toBe('ApiKey abc9');
  });

  it('redacta parejas [nombre, valor] y un arreglo de cabeceras sin clave', () => {
    expect(
      redact({
        headers: [
          ['api_key', 'abc9'],
          ['accept', 'x'],
        ],
      }),
    ).toEqual({
      headers: [
        ['api_key', REDACTED],
        ['accept', 'x'],
      ],
    });
    expect(redact(['Set-Cookie', ['a=abc9'], 'n', 1])).toEqual([
      'Set-Cookie',
      REDACTED,
      'n',
      1,
    ]);
  });

  it('una lista de nombres de campo no es una lista de cabeceras', () => {
    const fields = ['password', 'email', 1, 'x', 'host', 'cookie', 'accept'];
    expect(redact({ fields, allowedHeaders: ['token', 'x'] })).toEqual({
      fields,
      allowedHeaders: ['token', 'x'],
    });
  });

  // FIX3, L-1: con salidas reales, no escritas a mano.
  it('no deja secretos en lo que escribe util.inspect', () => {
    class Foo {
      a = 'abc9';
    }
    const loop: Record<string, unknown> = { a: 'abc9' };
    loop.self = loop;
    const values: unknown[] = [
      new Foo(),
      new Map([['a', 'abc9']]),
      new Set(['abc9']),
      Object.assign(Object.create(null) as object, { a: 'abc9' }),
      Object.assign(new Foo(), { [Symbol.toStringTag]: 'Tag' }),
      loop,
      ['abc9'],
      Object.assign(() => 1, { a: 'abc9' }),
      new Map([['a', new Foo()]]).entries(),
      `${'x'.repeat(80)}\n${'y'.repeat(80)}\nabc9`,
    ];
    for (const secret of values) {
      for (const compact of [3, false] as const) {
        const text = inspect({ secret, n: 'visto' }, { compact, depth: 5 });
        expect(text).toContain('abc9');
        const out = redact(text);
        expect(out).not.toContain('abc9');
        expect(out).toContain("n: 'visto'");
      }
    }
  });

  it('no pierde valores si dos claves quedan iguales al redactarlas', () => {
    expect(redact({ 'Bearer a1': 1, 'Bearer b2': 2, '_Bearer c3': 3 })).toEqual(
      {
        [`Bearer ${REDACTED}`]: 1,
        [`_Bearer ${REDACTED}`]: 2,
        [`__Bearer ${REDACTED}`]: 3,
      },
    );
    const big = Object.fromEntries(
      Array.from({ length: MAX_ITEMS + 1 }, (_, i) => [`k${i}`, i]),
    );
    expect(redact({ '[truncado]': 'x', ...big })).toMatchObject({
      '[truncado]': 'x',
      '_[truncado]': '2 claves',
    });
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

  // L-6: cada palabra de AUTH_WORD y la herencia a través de toJSON.
  it.each([
    'auth',
    'oauth',
    'oauth2',
    'OAuth2Callback',
    'authentication',
    'login',
    'signin',
    'mfa',
    'MFAData',
    '2fa',
    'totp_setup',
  ])('redacta code dentro de %p', (key) => {
    const expected = key === 'totp_setup' ? REDACTED : { code: REDACTED };
    expect(redact({ [key]: { code: '123456' } })).toEqual({ [key]: expected });
  });

  it('redacta code en el resultado de un toJSON dentro de auth', () => {
    const dto = { toJSON: () => ({ code: '123456', method: 'sms' }) };
    expect(redact({ auth: dto, other: { ...dto } })).toEqual({
      auth: { code: REDACTED, method: 'sms' },
      other: { code: '123456', method: 'sms' },
    });
  });

  it('un toJSON encadenado suma profundidad', () => {
    const chain = (n: number): object => ({
      toJSON: () => (n === 0 ? { fin: 1 } : chain(n - 1)),
    });
    expect(redact(chain(4))).toEqual({ fin: 1 });
    expect(redact(chain(5))).toBe('[MaxDepth]');
  });

  it('copia una subclase de Array a un arreglo simple', () => {
    class Lista extends Array<unknown> {
      toJSON() {
        return [{ password: 'p4ss' }];
      }
    }
    const list = Lista.from([{ password: 'p4ss' }, 'x']);
    const own = Object.assign(['y'], { toJSON: () => 'Bearer abc123' });
    const out = redact({ list, own }) as { list: unknown[] };
    expect(Object.getPrototypeOf(out.list)).toBe(Array.prototype);
    expect(JSON.stringify(out)).toBe(
      `{"list":[{"password":"${REDACTED}"},"x"],"own":["y"]}`,
    );
  });

  it('desenvuelve String, Number y Boolean', () => {
    const text = new String('Bearer abc123');
    const odd = Object.assign(new String('abc9'), { valueOf: () => ({}) });
    expect(
      redact([text, text, new Number(5), new Boolean(false), odd]),
    ).toEqual([
      `Bearer ${REDACTED}`,
      `Bearer ${REDACTED}`,
      5,
      false,
      undefined,
    ]);
  });

  it('trata como binario un Buffer ya convertido a JSON', () => {
    const data = JSON.parse(JSON.stringify(Buffer.from('huella'))) as object;
    expect(redact([data, { type: 'Buffer', data: 'x' }])).toEqual([
      '[Binary: 6 bytes]',
      { type: 'Buffer', data: 'x' },
    ]);
  });

  it('un arreglo se corta donde se llena la línea y dice cuánto falta', () => {
    const list = Array.from({ length: 50 }, () => 'a'.repeat(8_192));
    const out = redact(list) as string[];
    // Caben 31 textos; el siguiente queda en su marca y cierra el arreglo.
    expect(out).toHaveLength(33);
    expect(out[30]).toBe(list[0]);
    expect(out.slice(31)).toEqual([
      '[truncado: 8192 caracteres]',
      '[truncado: 18 elementos]',
    ]);
  });

  it('con la línea llena marca lo que falta en cada tipo de valor', () => {
    const full = () => {
      const budget = new LineBudget();
      budget.take(Infinity);
      return budget;
    };
    expect(redact('abc', full())).toBe('[truncado: 3 caracteres]');
    expect(redact(1, full())).toBe('[truncado]');
    expect(redact([1], full())).toBe('[truncado]');
    expect(redact({ a: 1 }, full())).toBe('[truncado]');
  });
});
