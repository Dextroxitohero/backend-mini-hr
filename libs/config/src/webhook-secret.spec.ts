import { randomBytes } from 'node:crypto';
import { apiConfigSchema } from './app-schemas';
import { ConfigValidationError, loadConfig } from './load-config';

const secretOf = (bytes: number) =>
  `whsec_${randomBytes(bytes).toString('base64')}`;

const load = (EMAIL_WEBHOOK_SECRET?: string, NODE_ENV = 'production') =>
  loadConfig(apiConfigSchema, {
    NODE_ENV,
    DATABASE_URL: 'postgresql://u:solo-prueba-unitaria@127.0.0.1:5432/db',
    REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
    EMAIL_WEBHOOK_SECRET,
  });

describe('EMAIL_WEBHOOK_SECRET', () => {
  it.each([24, 25, 32, 64])('acepta una clave de %i bytes', (bytes) => {
    const secret = secretOf(bytes);
    expect(load(secret).EMAIL_WEBHOOK_SECRET).toBe(secret);
  });

  it.each([undefined, '', '  '])(
    'es opcional también en production (%j)',
    (value) => {
      expect(load(value)).not.toHaveProperty('EMAIL_WEBHOOK_SECRET');
    },
  );

  it('está marcado como secreto', () => {
    expect(apiConfigSchema.EMAIL_WEBHOOK_SECRET.secret).toBe(true);
  });

  const good = secretOf(25);
  it.each([
    ['sin prefijo', good.slice(6)],
    ['con otro prefijo', good.replace('whsec_', 'whsk_')],
    ['corta', secretOf(23)],
    ['solo el prefijo', 'whsec_'],
    ['con espacios', `${good} ${good}`],
    [
      'con caracteres ajenos al base64',
      `${good.slice(0, 20)}-_${good.slice(22)}`,
    ],
    ['sin su relleno', good.replace(/=+$/, '')],
    ['de ejemplo', 'whsec_changeme/changeme/changeme/changeme'],
  ])(
    'rechaza una clave %s en cualquier ambiente, sin mostrarla',
    (_l, value) => {
      for (const nodeEnv of ['development', 'production']) {
        let caught: unknown;
        try {
          load(value, nodeEnv);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(ConfigValidationError);
        const { message } = caught as Error;
        expect(message).toMatch(/EMAIL_WEBHOOK_SECRET: (debe ser|parece)/);
        if (value !== 'whsec_') expect(message).not.toContain(value);
      }
    },
  );
});
