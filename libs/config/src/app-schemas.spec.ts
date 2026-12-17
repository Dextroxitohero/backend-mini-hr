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
    expect(loadConfig(gatewayConfigSchema, { NODE_ENV: 'production' })).toEqual(
      { NODE_ENV: 'production', GATEWAY_PORT: 3000 },
    );
    expect(loadConfig(apiConfigSchema, { NODE_ENV: 'staging' })).toEqual({
      NODE_ENV: 'staging',
      API_PORT: 3001,
    });
    expect(
      loadConfig(workerConfigSchema, {
        NODE_ENV: 'test',
        ...SYNTHETIC_SECRETS,
      }),
    ).toEqual({ NODE_ENV: 'test', ...SYNTHETIC_SECRETS });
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

  it('deja vacíos los secretos', () => {
    for (const schema of Object.values(appConfigSchemas)) {
      for (const [key, spec] of Object.entries(schema as ConfigSchema)) {
        if (spec.secret) expect(envExample[key] ?? '').toBe('');
      }
    }
  });
});
