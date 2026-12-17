import { oneOf, port, secret, utcTimeZone } from './fields';
import {
  ConfigValidationError,
  describeSchema,
  loadConfig,
} from './load-config';

const SECRET_VALUE = 'Zt9#q2Lw!r8Vb4Np6Xs1Kd3Hm7Jf5Gc0';

const schema = {
  MODE: oneOf(['dev', 'prod'] as const, { description: 'modo' }),
  HTTP_PORT: port({ default: 3000, description: 'puerto' }),
  TOKEN_SECRET: secret({ description: 'token' }),
  TZ: utcTimeZone(),
} as const;

function validationError(fn: () => unknown): ConfigValidationError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigValidationError) return error;
    throw error;
  }
  throw new Error('se esperaba ConfigValidationError');
}

describe('loadConfig', () => {
  it('devuelve configuración tipada, con defaults y congelada', () => {
    const config = loadConfig(schema, {
      MODE: 'prod',
      TOKEN_SECRET: SECRET_VALUE,
    });

    expect(config).toEqual({
      MODE: 'prod',
      HTTP_PORT: 3000,
      TOKEN_SECRET: SECRET_VALUE,
    });
    expect(Object.isFrozen(config)).toBe(true);
    expect(config.TZ).toBeUndefined();
  });

  it('falla si falta un secreto requerido (fail-fast)', () => {
    const error = validationError(() => loadConfig(schema, { MODE: 'dev' }));
    expect(error.issues).toEqual([
      { key: 'TOKEN_SECRET', reason: 'es obligatoria y no está definida' },
    ]);
  });

  it('reporta todos los problemas a la vez', () => {
    const error = validationError(() =>
      loadConfig(schema, {
        MODE: 'staging-x',
        HTTP_PORT: '99999',
        TZ: 'America/Mexico_City',
      }),
    );
    expect(error.issues.map((i) => i.key)).toEqual([
      'MODE',
      'HTTP_PORT',
      'TOKEN_SECRET',
      'TZ',
    ]);
    expect(error.message).toContain('Configuración inválida (4 problemas)');
  });

  it('nunca incluye valores recibidos en el mensaje de error', () => {
    const shortSecret = 'abc123-no-mostrar';
    const error = validationError(() =>
      loadConfig(schema, {
        MODE: 'valor-invalido-visible',
        TOKEN_SECRET: shortSecret,
      }),
    );
    expect(error.message).not.toContain(shortSecret);
    expect(error.message).not.toContain('valor-invalido-visible');
    expect(JSON.stringify(error.issues)).not.toContain(shortSecret);
  });

  it('ignora variables que no están en el esquema', () => {
    const config = loadConfig(schema, {
      MODE: 'dev',
      TOKEN_SECRET: SECRET_VALUE,
      OTRA: 'x',
    });
    expect(Object.keys(config)).not.toContain('OTRA');
  });
});

describe('describeSchema', () => {
  it('documenta obligatoriedad y defaults, nunca valores de secretos', () => {
    expect(describeSchema(schema)).toEqual([
      { name: 'MODE', description: 'modo', required: true, secret: false },
      {
        name: 'HTTP_PORT',
        description: 'puerto',
        required: false,
        secret: false,
        defaultValue: '3000',
      },
      {
        name: 'TOKEN_SECRET',
        description: 'token',
        required: true,
        secret: true,
      },
      {
        name: 'TZ',
        description: expect.any(String) as string,
        required: false,
        secret: false,
      },
    ]);
  });
});
