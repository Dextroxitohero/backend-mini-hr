import { randomBytes, randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { wrapJobData } from '@app/queue';
import {
  emailMessageKey,
  isEmailJobExpired,
  parseEmailJob,
  withoutDeliveredEmail,
  withoutEmailSecrets,
} from './email-job';
import type { EmailJobPayload } from './email-job';
import { EmailSendError } from './email-send-error';

const otp = randomBytes(8).toString('hex');
const request: EmailJobPayload = {
  idempotencyKey: randomUUID(),
  to: 'persona.privada@example.invalid',
  template: 'otp',
  templateVersion: 1,
  variables: { firstName: 'Ana' },
  secrets: { otp },
  expiresAt: '2026-12-31T12:00:00.000Z',
};
const context = { requestId: 'req-1', tenantId: 'tenant-1' };

function rejection(overrides: Record<string, unknown>): EmailSendError {
  try {
    parseEmailJob({ ...request, ...overrides });
  } catch (error) {
    expect(error).toBeInstanceOf(EmailSendError);
    return error as EmailSendError;
  }
  throw new Error('no lanzó');
}

describe('parseEmailJob', () => {
  it('acepta un job válido, con y sin secretos', () => {
    expect(parseEmailJob(request)).toEqual(request);
    const { secrets, ...rest } = request;
    void secrets;
    expect(parseEmailJob(rest)).toEqual(rest);
  });

  it.each([null, undefined, 'x', [], [request]])('rechaza %j', (data) => {
    expect(() => parseEmailJob(data)).toThrow(/^invalid_job/);
  });

  it.each<[string, Record<string, unknown>]>([
    ['un cuerpo ya generado', { html: '<p>x</p>' }],
    ['clave vacía', { idempotencyKey: '' }],
    ['clave con ":"', { idempotencyKey: 'otp:1' }],
    ['clave entera', { idempotencyKey: '123' }],
    ['clave que no es un UUID', { idempotencyKey: 'otp/3f6c' }],
    ['UUID v1', { idempotencyKey: '7d444840-9dc0-11d1-b245-5ffdce74fad2' }],
    [
      'UUID con otra variante',
      { idempotencyKey: '7d444840-9dc0-41d1-c245-5ffdce74fad2' },
    ],
    ['texto antes del UUID', { idempotencyKey: `x${randomUUID()}` }],
    ['texto después del UUID', { idempotencyKey: `${randomUUID()}x` }],
    ['sin fecha límite', { expiresAt: undefined }],
    ['fecha límite sin UTC', { expiresAt: '2026-12-31T12:00:00-06:00' }],
    ['fecha límite irreal', { expiresAt: '2026-02-30T12:00:00Z' }],
    ['fecha límite numérica', { expiresAt: 1_798_718_400_000 }],
    ['clave con un correo', { idempotencyKey: 'a@example.invalid' }],
    ['plantilla no válida', { template: '../otp' }],
    ['versión no entera', { templateVersion: 1.5 }],
    ['versión cero', { templateVersion: 0 }],
    ['sin variables', { variables: undefined }],
    ['variable no textual', { variables: { a: 1 } }],
    ['nombre de variable no válido', { variables: { 'a b': 'x' } }],
    ['variable larga', { variables: { a: 'x'.repeat(1_001) } }],
    [
      'demasiadas variables',
      {
        variables: Object.fromEntries(
          Array.from({ length: 31 }, (_, i) => [`v${i}`, 'x']),
        ),
      },
    ],
    ['secreto no textual', { secrets: { otp: 1 } }],
    ['nombre repetido', { secrets: { firstName: 'x' } }],
    ['marca no válida', { secretsRemoved: 'sí' }],
  ])('rechaza %s', (_name, overrides) => {
    expect(rejection(overrides)).toMatchObject({
      code: 'invalid_job',
      kind: 'permanent',
    });
  });

  it('acepta un UUID v7 e iguala mayúsculas y minúsculas', () => {
    const v7 = '01941f29-7c00-7aaa-9bbb-0123456789ab';
    for (const idempotencyKey of [v7, v7.toUpperCase()]) {
      expect(parseEmailJob({ ...request, idempotencyKey })).toMatchObject({
        idempotencyKey: v7,
      });
    }
  });

  it('una clave no válida no aparece en el error', () => {
    const error = rejection({ idempotencyKey: `otp-${otp}` });
    expect(error.message).toContain('idempotencyKey');
    expect(inspect(error)).not.toContain(otp);
  });

  it.each<[string, (value: string) => unknown]>([
    ['un texto', (value) => value],
    ['una lista', (value) => [value]],
    ['un nombre no válido', (value) => ({ [`a ${value}`]: value })],
    ['un valor no textual', (value) => ({ a: { value } })],
    ['un valor largo', (value) => ({ a: value.repeat(100) })],
  ])(
    'variables o secrets con formato no válido (%s): el error no muestra valores',
    (_name, build) => {
      for (const field of ['variables', 'secrets']) {
        const error = rejection({ [field]: build(otp) });
        expect(error.code).toBe('invalid_job');
        expect(error.message).toContain(`(${field})`);
        expect(inspect(error)).not.toContain(otp);
      }
    },
  );

  it('un destinatario no válido no aparece en el error', () => {
    const error = rejection({ to: 'persona.privada' });
    expect(error.code).toBe('invalid_recipient');
    expect(inspect(error)).not.toContain('persona.privada');
  });

  it.each<[string, string]>([
    ['otp', otp],
    ['resetToken', otp],
    ['verificationCode', otp],
    ['pin', otp],
    ['password', otp],
    ['credential', otp],
    ['api_key', otp],
    ['apiKey', otp],
    ['link', `https://app.example.invalid/reset?token=${otp}`],
    // Por la plantilla que lo declara: ni el nombre ni la URL lo delatan.
    ['resetUrl', `https://app.example.invalid/reset/${otp}`],
    ['invitationUrl', `https://app.example.invalid/i/${otp}`],
  ])('rechaza un secreto en variables (%s) sin mostrarlo', (name, value) => {
    const error = rejection({ variables: { [name]: value } });
    expect(error.code).toBe('invalid_job');
    expect(inspect(error)).not.toContain(otp);
  });

  it.each([
    ['company', 'Basic Solutions'],
    ['shippingNote', 'x'],
    ['loginUrl', 'https://app.example.invalid/login'],
  ])('no confunde %s con un secreto', (name, value) => {
    expect(() =>
      parseEmailJob({ ...request, variables: { [name]: value } }),
    ).not.toThrow();
  });
});

describe('emailMessageKey', () => {
  it('separa el mismo UUID por tenant; sin tenant es solo el UUID', () => {
    const { idempotencyKey: id } = request;
    expect(emailMessageKey('tenant-1', id)).toBe(`tenant-1/${id}`);
    expect(emailMessageKey('tenant-2', id)).toBe(`tenant-2/${id}`);
    expect(emailMessageKey(null, id)).toBe(id);
  });
});

describe('isEmailJobExpired', () => {
  const at = Date.parse(request.expiresAt);

  it('caduca justo en expiresAt, con y sin sobre', () => {
    for (const data of [request, wrapJobData(request, context)]) {
      expect(isEmailJobExpired(data, at - 1)).toBe(false);
      expect(isEmailJobExpired(data, at)).toBe(true);
    }
  });

  it('usa la hora actual por defecto', () => {
    const expiresAt = (ms: number) => new Date(Date.now() + ms).toISOString();
    const job = { ...request, expiresAt: expiresAt(60_000) };
    expect(isEmailJobExpired(job)).toBe(false);
    expect(isEmailJobExpired({ ...job, expiresAt: expiresAt(-1) })).toBe(true);
  });

  it('unos datos no válidos no cuentan como caducados', () => {
    expect(isEmailJobExpired({ otp }, at)).toBe(false);
  });
});

describe('withoutDeliveredEmail (F-6 de BE-07-004-FIX)', () => {
  const mark = { idempotencyKey: request.idempotencyKey, delivered: true };

  it('solo queda la clave, con y sin sobre, y repetirlo no cambia nada', () => {
    for (const [data, expected] of [
      [request, mark],
      [wrapJobData(request, context), wrapJobData(mark, context)],
    ]) {
      const clean = withoutDeliveredEmail(data);
      expect(clean).toEqual(expected);
      expect(withoutDeliveredEmail(clean)).toBe(clean);
    }
  });

  it('lo que queda no se puede volver a enviar', () => {
    expect(() => parseEmailJob(mark)).toThrow(EmailSendError);
  });

  it.each([
    { otp },
    { ...mark, to: request.to },
    { ...mark, delivered: otp },
    { ...mark, idempotencyKey: otp },
  ])('unos datos no válidos se descartan por completo (%#)', (data) => {
    const clean = withoutDeliveredEmail(data);
    expect(clean).toEqual({ invalid: true });
    expect(withoutDeliveredEmail(clean)).toBe(clean);
  });
});

describe('withoutEmailSecrets', () => {
  it('quita los secretos y conserva el contexto y lo demás', () => {
    const { secrets, ...rest } = request;
    void secrets;
    const clean = withoutEmailSecrets(wrapJobData(request, context));
    expect(clean).toEqual(
      wrapJobData({ ...rest, secretsRemoved: true }, context),
    );
    // Sigue siendo un job válido: el processor lo reconoce como ya limpiado.
    expect(withoutEmailSecrets(clean)).toBe(clean);
  });

  it('sin secretos devuelve el mismo objeto', () => {
    const { secrets, ...rest } = request;
    void secrets;
    const data = wrapJobData(rest, context);
    expect(withoutEmailSecrets(data)).toBe(data);
  });

  it('descarta por completo unos datos no válidos', () => {
    const invalid = { ...request, variables: { otp } };
    expect(withoutEmailSecrets(wrapJobData(invalid, context))).toEqual(
      wrapJobData({ invalid: true }, context),
    );
    expect(withoutEmailSecrets({ otp })).toEqual({ invalid: true });
  });

  it('unos datos no válidos ya descartados devuelven el mismo objeto (L-2)', () => {
    for (const data of [{ otp }, wrapJobData({ otp }, context)]) {
      const clean = withoutEmailSecrets(data);
      expect(withoutEmailSecrets(clean)).toBe(clean);
    }
    // Solo si no lleva nada más.
    for (const extra of [{ invalid: true, otp }, { invalid: otp }]) {
      expect(withoutEmailSecrets(extra)).toEqual({ invalid: true });
    }
  });
});
