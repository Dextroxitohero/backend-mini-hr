import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import type { EmailMessage } from './email-sender';
import { EmailSendError } from './email-send-error';
import type {
  EmailSendErrorCode,
  EmailSendErrorKind,
} from './email-send-error';
import { ResendEmailSender } from './resend-email-sender';
import type { FetchLike } from './resend-email-sender';

const apiKey = `re_${randomBytes(16).toString('hex')}`;
const from = 'Mini HR <no-reply@example.invalid>';
const message: EmailMessage = {
  to: 'persona.privada@example.invalid',
  subject: 'Asunto confidencial',
  html: '<p>Cuerpo confidencial</p>',
  text: 'Cuerpo confidencial',
  idempotencyKey: 'invitation/msg-1',
};
const PRIVATE = [
  apiKey,
  'persona.privada',
  'example.invalid',
  'Asunto',
  'confidencial',
  message.idempotencyKey,
];

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

function setup(fetch: FetchLike, timeoutMs?: number) {
  const mock = jest.fn(fetch);
  return {
    fetch: mock,
    sender: new ResendEmailSender({ apiKey, from, fetch: mock, timeoutMs }),
  };
}

async function failure(
  fetch: FetchLike,
  overrides: Partial<EmailMessage> = {},
  timeoutMs?: number,
): Promise<EmailSendError> {
  const error: unknown = await setup(fetch, timeoutMs)
    .sender.send({ ...message, ...overrides })
    .then(
      () => undefined,
      (reason: unknown) => reason,
    );
  expect(error).toBeInstanceOf(EmailSendError);
  return error as EmailSendError;
}

function expectNoPrivateData(value: unknown) {
  const text = inspect(value, { depth: 10, showHidden: true });
  for (const secret of PRIVATE) expect(text).not.toContain(secret);
}

describe('ResendEmailSender', () => {
  describe('petición', () => {
    it('envía el correo con la clave idempotente y devuelve el id del proveedor', async () => {
      const { sender, fetch } = setup(() =>
        Promise.resolve(json(200, { id: 'email-123' })),
      );

      await expect(sender.send(message)).resolves.toEqual({
        providerMessageId: 'email-123',
        simulated: false,
      });

      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, init] = fetch.mock.calls[0];
      expect(url).toBe('https://api.resend.com/emails');
      expect(init.method).toBe('POST');
      expect(init.redirect).toBe('manual');
      const headers = new Headers(init.headers);
      expect(headers.get('Idempotency-Key')).toBe(message.idempotencyKey);
      expect(headers.get('Authorization')).toBe(`Bearer ${apiKey}`);
      expect(headers.get('Content-Type')).toBe('application/json');
      expect(JSON.parse(init.body as string)).toEqual({
        from,
        to: [message.to],
        subject: message.subject,
        html: message.html,
        text: message.text,
      });
    });

    it('repite la misma clave idempotente al reintentar', async () => {
      const { sender, fetch } = setup(() =>
        Promise.resolve(json(200, { id: 'email-123' })),
      );
      await sender.send(message);
      await sender.send(message);
      const keys = fetch.mock.calls.map(([, init]) =>
        new Headers(init.headers).get('Idempotency-Key'),
      );
      expect(keys).toEqual([message.idempotencyKey, message.idempotencyKey]);
    });
  });

  describe('clasificación de respuestas', () => {
    it.each<[number, string, EmailSendErrorCode, EmailSendErrorKind]>([
      [302, 'x', 'configuration', 'permanent'],
      [400, 'validation_error', 'rejected', 'permanent'],
      [401, 'missing_api_key', 'configuration', 'permanent'],
      [403, 'suspended_api_key', 'configuration', 'permanent'],
      [404, 'not_found', 'configuration', 'permanent'],
      [405, 'method_not_allowed', 'configuration', 'permanent'],
      [408, 'x', 'timeout', 'retryable'],
      [409, 'invalid_idempotent_request', 'rejected', 'permanent'],
      [409, 'concurrent_idempotent_requests', 'in_progress', 'retryable'],
      [422, 'missing_required_field', 'rejected', 'permanent'],
      [429, 'rate_limit_exceeded', 'rate_limited', 'retryable'],
      [429, 'otro', 'rate_limited', 'retryable'],
      [429, 'daily_quota_exceeded', 'quota_exceeded', 'permanent'],
      [429, 'monthly_quota_exceeded', 'quota_exceeded', 'permanent'],
      [500, 'application_error', 'provider_unavailable', 'retryable'],
      [503, 'service_unavailable', 'provider_unavailable', 'retryable'],
    ])('HTTP %i %s → %s (%s)', async (status, name, code, kind) => {
      const error = await failure(() =>
        Promise.resolve(json(status, { name })),
      );
      expect(error).toMatchObject({
        code,
        kind,
        status,
        retryable: kind === 'retryable',
      });
      expect(error.message).toContain(`HTTP ${status}`);
    });

    it.each([
      ['daily_quota_exceeded', 'daily'],
      ['monthly_quota_exceeded', 'monthly'],
      ['rate_limit_exceeded', undefined],
    ])('429 %s expone la cuota %s', async (name, quota) => {
      const error = await failure(() => Promise.resolve(json(429, { name })));
      expect(error.quota).toBe(quota);
    });

    it.each([
      [429, 'rate_limited'],
      [502, 'provider_unavailable'],
      [422, 'rejected'],
      [409, 'rejected'],
    ])('HTTP %i sin JSON se clasifica por el estado', async (status, code) => {
      const error = await failure(() =>
        Promise.resolve(new Response('<html>error</html>', { status })),
      );
      expect(error.code).toBe(code);
    });

    it('un error cuyo cuerpo no se puede leer se clasifica por el estado', async () => {
      const response = json(422, {});
      jest.spyOn(response, 'text').mockRejectedValue(new Error('cortado'));
      const error = await failure(() => Promise.resolve(response));
      expect(error.code).toBe('rejected');
    });

    it.each([
      ['HTML', '<html>ok</html>'],
      ['vacía', ''],
      ['null', 'null'],
      ['sin id', '{}'],
      ['con id vacío', '{"id":""}'],
      ['con id no textual', '{"id":7}'],
    ])('HTTP 200 con respuesta %s es reintentable', async (_name, body) => {
      const error = await failure(() => Promise.resolve(new Response(body)));
      expect(error).toMatchObject({
        code: 'invalid_response',
        kind: 'retryable',
      });
    });
  });

  describe('red y timeout', () => {
    it('un fallo de red es reintentable e indica el código del sistema', async () => {
      const cause = Object.assign(new Error('x'), { code: 'ECONNRESET' });
      const error = await failure(() =>
        Promise.reject(new TypeError('fetch failed', { cause })),
      );
      expect(error).toMatchObject({ code: 'network', kind: 'retryable' });
      expect(error.message).toContain('ECONNRESET');
    });

    it.each([undefined, 'texto', new Error('sin código')])(
      'un rechazo sin código (%p) también es un fallo de red',
      async (reason) => {
        const error = await failure(() =>
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          Promise.reject(reason),
        );
        expect(error.code).toBe('network');
      },
    );

    it('al vencer el plazo aborta la petición y es reintentable', async () => {
      let signal: AbortSignal | null | undefined;
      const error = await failure(
        (_url, init) => {
          signal = init.signal;
          return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          });
        },
        {},
        10,
      );
      expect(error).toMatchObject({ code: 'timeout', kind: 'retryable' });
      expect(signal?.aborted).toBe(true);
    });

    it('el plazo cubre también la lectura del cuerpo', async () => {
      const response = json(200, { id: 'email-123' });
      jest
        .spyOn(response, 'text')
        .mockReturnValue(new Promise<string>(() => undefined));
      const error = await failure(() => Promise.resolve(response), {}, 10);
      expect(error.code).toBe('timeout');
    });

    it('no deja el temporizador activo al terminar', async () => {
      const clear = jest.spyOn(global, 'clearTimeout');
      const set = jest.spyOn(global, 'setTimeout');
      try {
        await setup(() =>
          Promise.resolve(json(200, { id: 'email-123' })),
        ).sender.send(message);
        const call = set.mock.calls.findIndex(([, ms]) => ms === 5_000);
        expect(call).not.toBe(-1);
        expect(clear).toHaveBeenCalledWith(set.mock.results[call].value);
      } finally {
        clear.mockRestore();
        set.mockRestore();
      }
    });
  });

  describe('validación previa', () => {
    it.each<[EmailSendErrorCode, Partial<EmailMessage>]>([
      ['invalid_recipient', { to: '' }],
      ['invalid_recipient', { to: 'sin-arroba' }],
      ['invalid_recipient', { to: 'a@example.invalid, b@example.invalid' }],
      ['invalid_recipient', { to: 'a,b@example.invalid' }],
      ['invalid_recipient', { to: 'A <a@example.invalid>' }],
      ['invalid_recipient', { to: 'a@example.invalid\nBcc:b' }],
      ['invalid_message', { subject: '  ' }],
      ['invalid_message', { subject: 'a\r\nBcc: b' }],
      ['invalid_message', { idempotencyKey: '' }],
      ['invalid_message', { idempotencyKey: 'a\nb' }],
      ['invalid_message', { idempotencyKey: 'a'.repeat(257) }],
    ])('%s sin llamar al proveedor: %j', async (code, overrides) => {
      const fetch = jest.fn<Promise<Response>, []>();
      const error = await failure(fetch, overrides);
      expect(error).toMatchObject({ code, kind: 'permanent' });
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('sin PII ni clave', () => {
    const leak = PRIVATE.join(' ');

    it.each<[string, FetchLike]>([
      [
        'respuesta que cita los datos',
        () => Promise.resolve(json(422, { name: leak, message: leak })),
      ],
      ['respuesta no JSON', () => Promise.resolve(new Response(leak))],
      [
        'error de fetch',
        () =>
          Promise.reject(
            Object.assign(
              new TypeError(leak, {
                cause: Object.assign(new Error(leak), { code: leak }),
              }),
              { code: leak },
            ),
          ),
      ],
    ])('%s: ni el error ni los logs los contienen', async (_name, fetch) => {
      const lines: unknown[] = [];
      const record = (...args: unknown[]) => void lines.push(args);
      Logger.overrideLogger({
        log: record,
        error: record,
        warn: record,
        debug: record,
        verbose: record,
      });
      try {
        const error = await failure(fetch);
        expectNoPrivateData(error);
        expectNoPrivateData(lines);
      } finally {
        Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
      }
    });

    it('un destinatario inválido no aparece en el error', async () => {
      const error = await failure(jest.fn(), {
        to: 'persona.privada example.invalid',
      });
      expectNoPrivateData(error);
    });

    it('un asunto inválido no aparece en el error', async () => {
      const error = await failure(jest.fn(), {
        subject: 'Asunto confidencial\nBcc: persona.privada@example.invalid',
      });
      expect(error.code).toBe('invalid_message');
      expectNoPrivateData(error);
    });

    it('la instancia no muestra la clave al inspeccionarla o serializarla', () => {
      const { sender } = setup(jest.fn());
      expect(inspect(sender, { showHidden: true })).not.toContain(apiKey);
      expect(JSON.stringify(sender)).not.toContain(apiKey);
    });
  });
});

describe('EmailSendError', () => {
  it('pasa el mensaje por sanitizeError', () => {
    const token = randomBytes(12).toString('hex');
    const error = new EmailSendError('network', { reason: `Bearer ${token}` });
    expect(error.message).toContain('Bearer ***');
    expect(inspect(error)).not.toContain(token);
  });
});
