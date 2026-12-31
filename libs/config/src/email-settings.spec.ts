import { randomBytes } from 'node:crypto';
import { workerConfigSchema } from './app-schemas';
import { resolveEmailSettings } from './email-settings';
import { ConfigValidationError, loadConfig } from './load-config';

const apiKey = `re_${randomBytes(16).toString('hex')}`;
const from = 'Mini HR <no-reply@example.invalid>';

function load(env: Record<string, string>) {
  return loadConfig(workerConfigSchema, {
    REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
    ...env,
  });
}

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigValidationError);
    return (error as Error).message;
  }
  throw new Error('no lanzó');
}

describe('RESEND_API_KEY y EMAIL_FROM', () => {
  it.each([
    'no-reply@example.invalid',
    'Mini HR <no-reply@example.invalid>',
    'Nómina Ñ <a.b+c@mail.example.invalid>',
  ])('EMAIL_FROM acepta %s', (value) => {
    expect(load({ NODE_ENV: 'test', EMAIL_FROM: value }).EMAIL_FROM).toBe(
      value,
    );
  });

  it.each([
    'privado',
    'privado@localhost',
    'privado@@example.invalid',
    'privado@-x.invalid',
    '<privado@example.invalid>',
    'Mini HR <privado@example.invalid',
    'Mini, HR <privado@example.invalid>',
    'Mini\nBcc: x <privado@example.invalid>',
    'Mini\nHR <privado@example.invalid>',
    'privado@example.invalid, privado@example.invalid',
  ])('EMAIL_FROM rechaza %j sin mostrarlo', (value) => {
    const message = messageOf(() =>
      load({ NODE_ENV: 'test', EMAIL_FROM: value }),
    );
    expect(message).toMatch(/EMAIL_FROM: debe ser/);
    expect(message).not.toContain('privado');
  });

  it.each([
    ['sin prefijo', apiKey.slice(3)],
    ['corta', apiKey.slice(0, 12)],
    ['con espacios', `${apiKey} x`],
    ['con salto de línea', `${apiKey}\nx`],
    ['de ejemplo', 're_changeme_changeme_changeme'],
  ])(
    'RESEND_API_KEY rechaza una clave %s en cualquier ambiente, sin mostrarla',
    (_name, value) => {
      for (const NODE_ENV of ['development', 'production']) {
        const message = messageOf(() =>
          load({ NODE_ENV, RESEND_API_KEY: value }),
        );
        expect(message).toMatch(/RESEND_API_KEY: (no tiene|parece)/);
        expect(message).not.toContain(value);
        expect(message).not.toContain(value.slice(0, 12));
      }
    },
  );
});

describe('resolveEmailSettings', () => {
  it.each(['development', 'test', 'staging'])(
    '%s sin clave: adaptador nulo, aunque haya remitente',
    (NODE_ENV) => {
      expect(resolveEmailSettings(load({ NODE_ENV }))).toEqual({
        provider: 'null',
      });
      expect(
        resolveEmailSettings(load({ NODE_ENV, EMAIL_FROM: from })),
      ).toEqual({ provider: 'null' });
    },
  );

  it.each(['development', 'staging', 'production'])(
    '%s con clave y remitente: Resend',
    (NODE_ENV) => {
      expect(
        resolveEmailSettings(
          load({ NODE_ENV, RESEND_API_KEY: apiKey, EMAIL_FROM: from }),
        ),
      ).toEqual({ provider: 'resend', apiKey, from });
    },
  );

  it.each([undefined, '', '   '])(
    'production sin clave (%j) falla e indica también el remitente',
    (value) => {
      const env: Record<string, string> = { NODE_ENV: 'production' };
      if (value !== undefined) env.RESEND_API_KEY = value;
      const message = messageOf(() => resolveEmailSettings(load(env)));
      expect(message).toMatch(/RESEND_API_KEY: es obligatoria/);
      expect(message).toMatch(/EMAIL_FROM: es obligatorio/);
    },
  );

  it('production sin clave falla aunque haya remitente, sin mostrarlo', () => {
    const message = messageOf(() =>
      resolveEmailSettings(load({ NODE_ENV: 'production', EMAIL_FROM: from })),
    );
    expect(message).toMatch(/RESEND_API_KEY/);
    expect(message).not.toContain('EMAIL_FROM');
    expect(message).not.toContain('no-reply');
  });

  it.each(['development', 'production'])(
    '%s con clave y sin remitente falla sin mostrar la clave',
    (NODE_ENV) => {
      const message = messageOf(() =>
        resolveEmailSettings(load({ NODE_ENV, RESEND_API_KEY: apiKey })),
      );
      expect(message).toMatch(/EMAIL_FROM: es obligatorio/);
      expect(message).not.toContain(apiKey);
    },
  );
});
