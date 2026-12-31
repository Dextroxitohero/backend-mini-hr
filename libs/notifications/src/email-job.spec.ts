import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { wrapJobData } from '@app/queue';
import { parseEmailJob, withoutEmailSecrets } from './email-job';
import type { EmailJobRequest } from './email-job';
import { EmailSendError } from './email-send-error';

const otp = randomBytes(8).toString('hex');
const request: EmailJobRequest = {
  idempotencyKey: 'otp/3f6c',
  to: 'persona.privada@example.invalid',
  template: 'otp',
  templateVersion: 1,
  variables: { firstName: 'Ana' },
  secrets: { otp },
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
    ['clave entera negativa', { idempotencyKey: '-5' }],
    ['clave con un correo', { idempotencyKey: 'a@example.invalid' }],
    ['clave larga', { idempotencyKey: 'a'.repeat(129) }],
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
    ['link', `https://app.example.invalid/reset?token=${otp}`],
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
});
