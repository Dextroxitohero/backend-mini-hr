import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import {
  apiConfigSchema,
  appConfigSchemas,
  gatewayConfigSchema,
  workerConfigSchema,
} from './app-schemas';
import { ConfigValidationError, loadConfig } from './load-config';
import type { ConfigSchema } from './load-config';

// Valores sintéticos (no reales) para los secretos, que en .env.example van vacíos.
const SYNTHETIC_SECRETS = {
  REDIS_URL: 'redis://:solo-prueba-unitaria-123@127.0.0.1:6379/0',
  DATABASE_URL:
    'postgresql://minihr:solo-prueba-unitaria-456@127.0.0.1:5432/minihr',
};

const envExample = parseEnv(
  readFileSync(join(__dirname, '..', '..', '..', '.env.example'), 'utf8'),
);

describe('esquemas por app', () => {
  it('NODE_ENV es obligatoria: sin ella ninguna app arranca', () => {
    for (const schema of Object.values(appConfigSchemas)) {
      expect(() => loadConfig(schema, {})).toThrow(ConfigValidationError);
    }
  });

  it('cargan con valores mínimos y aplican los puertos de desarrollo', () => {
    expect(
      loadConfig(gatewayConfigSchema, {
        NODE_ENV: 'production',
        API_INTERNAL_URL: 'http://api.internal:3001',
      }),
    ).toEqual({
      NODE_ENV: 'production',
      GATEWAY_PORT: 3000,
      API_INTERNAL_URL: 'http://api.internal:3001',
      GATEWAY_PROXY_TIMEOUT_MS: 15_000,
      GATEWAY_MAX_BODY_BYTES: 1_048_576,
      GATEWAY_TRUSTED_PROXY_HOPS: 0,
      GATEWAY_READINESS_TIMEOUT_MS: 2_000,
      GATEWAY_WEBHOOK_RATE_LIMIT: 600,
    });
    expect(
      loadConfig(apiConfigSchema, {
        NODE_ENV: 'staging',
        ...SYNTHETIC_SECRETS,
      }),
    ).toEqual({
      NODE_ENV: 'staging',
      API_PORT: 3001,
      API_READINESS_TIMEOUT_MS: 1_000,
      ...SYNTHETIC_SECRETS,
    });
    expect(
      loadConfig(workerConfigSchema, {
        NODE_ENV: 'test',
        ...SYNTHETIC_SECRETS,
      }),
    ).toEqual({
      NODE_ENV: 'test',
      REDIS_URL: SYNTHETIC_SECRETS.REDIS_URL,
      WORKER_SHUTDOWN_TIMEOUT_MS: 8_000,
      EMAIL_QUEUE_ATTEMPTS: 5,
      EMAIL_QUEUE_BACKOFF_MS: 5_000,
      EMAIL_QUEUE_TTL_MS: 900_000,
      EMAIL_DLQ_RETENTION_DAYS: 14,
    });
  });

  it('rechazan una zona horaria de servidor distinta de UTC', () => {
    expect(() =>
      loadConfig(workerConfigSchema, {
        NODE_ENV: 'production',
        TZ: 'America/Mexico_City',
        ...SYNTHETIC_SECRETS,
      }),
    ).toThrow(/TZ: debe ser UTC/);
  });
});

describe('gateway', () => {
  it('exige API_INTERNAL_URL y rechaza credenciales embebidas', () => {
    expect(() =>
      loadConfig(gatewayConfigSchema, { NODE_ENV: 'production' }),
    ).toThrow(/API_INTERNAL_URL: es obligatoria/);
    expect(() =>
      loadConfig(gatewayConfigSchema, {
        NODE_ENV: 'production',
        API_INTERNAL_URL: 'http://user:pw@api.internal:3001',
      }),
    ).toThrow(/API_INTERNAL_URL: no debe contener credenciales/);
  });
});

describe('api', () => {
  it('exige DATABASE_URL y REDIS_URL (fail-fast) sin mostrar valores', () => {
    let caught: unknown;
    try {
      loadConfig(apiConfigSchema, {
        NODE_ENV: 'production',
        DATABASE_URL: 'mysql://u:solo-prueba-unitaria-456@db.internal:3306/x',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConfigValidationError);
    const message = (caught as Error).message;
    expect(message).toMatch(
      /DATABASE_URL: debe usar protocolo postgres o postgresql/,
    );
    expect(message).toMatch(/REDIS_URL: es obligatoria/);
    expect(message).not.toContain('db.internal');
    expect(message).not.toContain('solo-prueba-unitaria');
  });
});

describe('worker', () => {
  const env = { NODE_ENV: 'production', ...SYNTHETIC_SECRETS };

  it.each(['1000', '20000', '300000'])(
    'WORKER_SHUTDOWN_TIMEOUT_MS acepta %s',
    (value) => {
      expect(
        loadConfig(workerConfigSchema, {
          ...env,
          WORKER_SHUTDOWN_TIMEOUT_MS: value,
        }),
      ).toMatchObject({ WORKER_SHUTDOWN_TIMEOUT_MS: Number(value) });
    },
  );

  it.each(['0', '999', '300001', '1.5', 'nunca'])(
    'WORKER_SHUTDOWN_TIMEOUT_MS rechaza %s (caso negativo)',
    (value) => {
      expect(() =>
        loadConfig(workerConfigSchema, {
          ...env,
          WORKER_SHUTDOWN_TIMEOUT_MS: value,
        }),
      ).toThrow(
        'WORKER_SHUTDOWN_TIMEOUT_MS: debe ser un entero entre 1000 y 300000',
      );
    },
  );
});

describe('worker: cola email', () => {
  const env = { NODE_ENV: 'production', ...SYNTHETIC_SECRETS };

  it.each([
    ['EMAIL_QUEUE_ATTEMPTS', 1, 8],
    ['EMAIL_QUEUE_BACKOFF_MS', 1_000, 60_000],
    ['EMAIL_QUEUE_TTL_MS', 60_000, 86_400_000],
    ['EMAIL_DLQ_RETENTION_DAYS', 1, 30],
  ] as const)('%s acepta solo enteros en %i..%i', (key, min, max) => {
    for (const good of [min, max]) {
      expect(
        loadConfig(workerConfigSchema, { ...env, [key]: String(good) }),
      ).toMatchObject({ [key]: good });
    }
    for (const bad of [String(min - 1), String(max + 1), '2.5', 'abc']) {
      expect(() =>
        loadConfig(workerConfigSchema, { ...env, [key]: bad }),
      ).toThrow(`${key}: debe ser un entero entre ${min} y ${max}`);
    }
  });
});

describe('timeouts de readiness', () => {
  const base = {
    NODE_ENV: 'production',
    API_INTERNAL_URL: 'http://api.internal:3001',
    ...SYNTHETIC_SECRETS,
  };

  it.each([
    ['gateway', gatewayConfigSchema, 'GATEWAY_READINESS_TIMEOUT_MS'],
    ['api', apiConfigSchema, 'API_READINESS_TIMEOUT_MS'],
  ] as const)(
    '%s: %s acepta solo enteros en 100..5000 ms',
    (_a, schema, key) => {
      for (const bad of ['99', '5001', '1.5', 'abc']) {
        expect(() => loadConfig(schema, { ...base, [key]: bad })).toThrow(
          `${key}: debe ser un entero entre 100 y 5000`,
        );
      }
      expect(loadConfig(schema, { ...base, [key]: '250' })).toMatchObject({
        [key]: 250,
      });
    },
  );

  it('GATEWAY_WEBHOOK_RATE_LIMIT acepta solo enteros en 1..100000', () => {
    const load = (value: string) =>
      loadConfig(gatewayConfigSchema, {
        ...base,
        GATEWAY_WEBHOOK_RATE_LIMIT: value,
      }).GATEWAY_WEBHOOK_RATE_LIMIT;
    for (const bad of ['0', '-1', '100001', '1.5', 'abc']) {
      expect(() => load(bad)).toThrow(
        'GATEWAY_WEBHOOK_RATE_LIMIT: debe ser un entero entre 1 y 100000',
      );
    }
    expect([load('1'), load('100000')]).toEqual([1, 100_000]);
  });

  it('por defecto el Gateway espera más que cada comprobación de la API', () => {
    const gateway = loadConfig(gatewayConfigSchema, base);
    const api = loadConfig(apiConfigSchema, base);
    expect(gateway.GATEWAY_READINESS_TIMEOUT_MS).toBeGreaterThan(
      api.API_READINESS_TIMEOUT_MS,
    );
  });
});

describe('docs/configuration.md', () => {
  const doc = readFileSync(
    join(__dirname, '..', '..', '..', 'docs', 'configuration.md'),
    'utf8',
  );

  it.each(Object.entries(appConfigSchemas))(
    'documenta todas las variables de %s',
    (_app, schema) => {
      for (const key of Object.keys(schema)) {
        expect(doc).toContain('| `' + key + '` |');
      }
    },
  );
});

describe('.env.example', () => {
  const schemas = Object.entries(appConfigSchemas);

  it.each(schemas)('documenta todas las variables de %s', (_app, schema) => {
    for (const key of Object.keys(schema)) {
      expect(Object.keys(envExample)).toContain(key);
    }
  });

  it.each(schemas)('sus valores son válidos para %s', (_app, schema) => {
    expect(() =>
      loadConfig(schema, { ...envExample, ...SYNTHETIC_SECRETS }),
    ).not.toThrow();
  });

  it('el worker no arranca con .env.example tal cual: REDIS_URL es un secreto vacío', () => {
    expect(() => loadConfig(workerConfigSchema, envExample)).toThrow(
      /REDIS_URL: es obligatoria/,
    );
  });

  it('la API no arranca con .env.example tal cual: DATABASE_URL y REDIS_URL vacías', () => {
    expect(() => loadConfig(apiConfigSchema, envExample)).toThrow(
      /DATABASE_URL: es obligatoria[\s\S]*REDIS_URL: es obligatoria/,
    );
  });

  it('RESEND_API_KEY y las URL con credenciales están marcadas como secretos', () => {
    expect(workerConfigSchema.RESEND_API_KEY.secret).toBe(true);
    expect(workerConfigSchema.REDIS_URL.secret).toBe(true);
    expect(apiConfigSchema.DATABASE_URL.secret).toBe(true);
  });

  it('deja vacíos los secretos', () => {
    for (const schema of Object.values(appConfigSchemas)) {
      for (const [key, spec] of Object.entries(schema as ConfigSchema)) {
        if (spec.secret) expect(envExample[key] ?? '').toBe('');
      }
    }
  });
});
