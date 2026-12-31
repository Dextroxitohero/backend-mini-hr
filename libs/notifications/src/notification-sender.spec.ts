import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { JsonLogger, RequestContext } from '@app/common';
import { EmailJobQueue, parseEmailRequest } from './email-queue';
import type { EmailJobPayload, EmailJobRequest } from './email-job';
import {
  MessageRepository,
  toAttempted,
  toDelivered,
  toFailed,
  toSent,
} from './messages';
import type {
  MessageStatus,
  MessageTransition,
  NotificationMessageRecord,
} from './messages';
import { NotificationSender } from './notification-sender';
import type { NotificationRequest } from './notification-sender';
import { NotificationDeliveryPolicy } from './preferences';
import type {
  NotificationPreferenceRecord,
  NotificationPreferenceRepository,
} from './preferences';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NOW = new Date('2026-12-31T12:00:00.000Z');
const OTP = randomBytes(8).toString('hex');
const TO = 'persona.privada@empresa.example';
const NAME = 'Nombre-Privado';

/** Registro en memoria: solo existe en este spec. */
class InMemoryMessages extends MessageRepository {
  rows: NotificationMessageRecord[] = [];
  /** Se ejecuta antes de cada transición: otra petición que se adelanta. */
  beforeTransition: () => void = () => undefined;

  readonly create = jest.fn((message: NotificationMessageRecord) => {
    this.rows.push(message);
    return Promise.resolve();
  });

  readonly transition = jest.fn(
    (
      tenantId: string,
      key: string,
      { from, changes }: MessageTransition,
    ): Promise<NotificationMessageRecord | null> => {
      this.beforeTransition();
      const index = this.rows.findIndex(
        (r) =>
          r.tenantId === tenantId &&
          r.idempotencyKey === key &&
          from.includes(r.status),
      );
      if (index < 0) return Promise.resolve(null);
      this.rows[index] = { ...this.rows[index], ...changes };
      return Promise.resolve(this.rows[index]);
    },
  );

  findById = () => Promise.reject(new Error('sin uso'));
  list = () => Promise.reject(new Error('sin uso'));
}

/** Cola en memoria, con la validación real. */
class FakeQueue extends EmailJobQueue {
  readonly jobs = new Map<string, EmailJobPayload>();

  readonly enqueue = jest.fn((request: EmailJobRequest) => {
    this.jobs.set(
      `${RequestContext.current()?.tenantId}/${request.idempotencyKey}`,
      parseEmailRequest(request),
    );
    return Promise.resolve();
  });

  readonly find = jest.fn(
    (tenantId: string, key: string): Promise<EmailJobPayload | null> =>
      Promise.resolve(this.jobs.get(`${tenantId}/${key}`) ?? null),
  );
}

const welcome: NotificationRequest = {
  tenantId: 'tenant-a',
  userId: 'usuario-a',
  to: TO,
  eventType: 'welcome',
  variables: {
    firstName: NAME,
    companyName: 'Empresa',
    loginUrl: 'https://app.example.invalid/login',
  },
};
const otp: NotificationRequest = {
  ...welcome,
  eventType: 'otp',
  variables: { firstName: NAME },
  secrets: { otp: OTP },
  expiresAt: '2026-12-31T12:10:00.000Z',
};

describe('NotificationSender', () => {
  let messages: InMemoryMessages;
  let queue: FakeQueue;
  let findByUser: jest.Mock<Promise<NotificationPreferenceRecord[]>>;
  let sender: NotificationSender;
  let lines: string[];

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    lines = [];
    Logger.overrideLogger(
      new JsonLogger({
        service: 'api',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
      }),
    );
    messages = new InMemoryMessages();
    queue = new FakeQueue();
    findByUser = jest.fn(() => Promise.resolve([]));
    sender = new NotificationSender(
      messages,
      queue,
      new NotificationDeliveryPolicy({
        findByUser,
      } as unknown as NotificationPreferenceRepository),
    );
  });
  afterEach(() => {
    jest.useRealTimers();
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  const optOut = (eventType: 'welcome' | 'otp') =>
    findByUser.mockResolvedValue([
      {
        tenantId: 'tenant-a',
        userId: 'usuario-a',
        eventType,
        channel: 'email',
        allowed: false,
      },
    ]);

  async function send(request: NotificationRequest) {
    const outcome = await sender.send(request);
    if (outcome.status !== 'queued') throw new Error('no se encoló');
    return outcome.message;
  }

  describe('send', () => {
    it('registra el mensaje queued, con el destino enmascarado, y lo encola', async () => {
      const message = await send({ ...welcome, companyId: 'empresa-1' });
      expect(message).toEqual({
        id: expect.stringMatching(UUID_V4) as string,
        idempotencyKey: message.id,
        tenantId: 'tenant-a',
        companyId: 'empresa-1',
        userId: 'usuario-a',
        channel: 'email',
        eventType: 'welcome',
        templateCode: 'welcome',
        templateVersion: 1,
        recipient: 'p***@e***.example',
        status: 'queued',
        retryable: false,
        failureReason: null,
        attempts: 0,
        provider: null,
        providerMessageId: null,
        createdAt: NOW,
        sentAt: null,
        deliveredAt: null,
      });
      expect(messages.rows).toEqual([message]);
      expect([...queue.jobs.keys()]).toEqual([`tenant-a/${message.id}`]);
      expect(messages.create.mock.invocationCallOrder[0]).toBeLessThan(
        queue.enqueue.mock.invocationCallOrder[0],
      );
    });

    it('el UUID es del servidor: ignora un id o una clave de quien llama', async () => {
      const forged = '7d444840-9dc0-41d1-9245-5ffdce74fad2';
      const request = { ...welcome, id: forged, idempotencyKey: forged };
      const ids = [await send(request), await send(request)].map((m) => m.id);
      expect(new Set([...ids, forged]).size).toBe(3);
      expect(JSON.stringify([...queue.jobs])).not.toContain(forged);
    });

    it('sin empresa, el mensaje es de todo el tenant', async () => {
      expect((await send(welcome)).companyId).toBeNull();
    });

    it('conserva el requestId y usa el tenant del mensaje', async () => {
      const seen: unknown[] = [];
      queue.enqueue.mockImplementation(() => {
        seen.push(RequestContext.current());
        return Promise.resolve();
      });
      await RequestContext.run({ requestId: 'req-1', tenantId: 'otro' }, () =>
        sender.send(welcome),
      );
      expect(seen).toEqual([{ requestId: 'req-1', tenantId: 'tenant-a' }]);
    });

    it('no guarda ni registra secretos, variables ni la dirección completa', async () => {
      queue.enqueue.mockRejectedValueOnce(new Error('caído'));
      await expect(sender.send(otp)).rejects.toThrow();
      await send(otp);
      const written = JSON.stringify([
        messages.rows,
        messages.create.mock.calls,
        messages.transition.mock.calls,
        lines,
      ]);
      for (const text of [OTP, TO, NAME]) expect(written).not.toContain(text);
      // El job sí los necesita para generar el correo.
      expect(JSON.stringify([...queue.jobs])).toContain(OTP);
    });

    it('respeta la baja de un tipo no crítico: ni registro ni cola', async () => {
      optOut('welcome');
      await expect(sender.send(welcome)).resolves.toEqual({
        status: 'suppressed',
      });
      expect(messages.rows).toEqual([]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('un crítico se envía aunque haya una baja, sin leer las preferencias', async () => {
      optOut('otp');
      await send(otp);
      expect(findByUser).not.toHaveBeenCalled();
    });

    it('si no se pueden leer las preferencias, no envía', async () => {
      findByUser.mockRejectedValue(new Error('caído'));
      await expect(sender.send(welcome)).rejects.toThrow('caído');
      expect(messages.rows).toEqual([]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('un destinatario sin cuenta no tiene preferencias', async () => {
      optOut('welcome');
      await send({ ...welcome, userId: null });
      expect(findByUser).not.toHaveBeenCalled();
    });

    it.each<[string, NotificationRequest]>([
      ['secretos sin expiresAt', { ...otp, expiresAt: undefined }],
      ['ya caducado', { ...otp, expiresAt: NOW.toISOString() }],
      ['una variable de más', { ...otp, variables: { firstName: 'A', x: '' } }],
      [
        'un nombre con un dominio',
        { ...otp, variables: { firstName: 'malo.com' } },
      ],
      ['un destino no válido', { ...welcome, to: 'persona' }],
    ])('rechaza %s antes de registrar nada', async (_name, request) => {
      await expect(sender.send(request)).rejects.toMatchObject({
        name: 'EmailSendError',
        retryable: false,
      });
      expect(messages.create).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('si no se puede registrar, no encola', async () => {
      messages.create.mockRejectedValueOnce(new Error('caído'));
      await expect(sender.send(otp)).rejects.toThrow('caído');
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('si falla la cola: failed, no reintentable, y 503 sin el error original', async () => {
      queue.enqueue.mockRejectedValue(new Error(`HSET ${OTP}`));
      const error: unknown = await sender
        .send(welcome)
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect((error as Error).cause).toBeUndefined();
      expect(messages.rows).toMatchObject([
        { status: 'failed', retryable: false, failureReason: 'enqueue_failed' },
      ]);
      expect(lines).toHaveLength(1);
    });

    it('si tampoco se puede marcar como failed, lo registra y responde 503', async () => {
      queue.enqueue.mockRejectedValue(new Error('caída'));
      messages.transition.mockRejectedValue(new Error('caído'));
      await expect(sender.send(welcome)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(lines).toHaveLength(2);
    });

    it('un tenant que el sobre no admite no llega a la cola', async () => {
      await expect(
        sender.send({ ...welcome, tenantId: 'tenant/a' }),
      ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(queue.enqueue).not.toHaveBeenCalled();
    });
  });

  describe('retry', () => {
    /** Mensaje enviado y fallido, como lo deja el Worker. */
    async function failedMessage(
      request = welcome,
      retryable = true,
    ): Promise<NotificationMessageRecord> {
      const { idempotencyKey } = await send(request);
      const message = await messages.transition(
        'tenant-a',
        idempotencyKey,
        toFailed({ attempts: 5, retryable, failureReason: 'network' }),
      );
      queue.enqueue.mockClear();
      messages.transition.mockClear();
      return message!;
    }
    const conflict = { code: 'CONFLICT' };

    it('vuelve a queued con otra clave y encola los mismos datos', async () => {
      const message = await failedMessage();
      jest.setSystemTime(NOW.getTime() + 3_600_000);
      const retried = await sender.retry(message);
      expect(retried).toEqual({
        ...message,
        status: 'queued',
        retryable: false,
        failureReason: null,
        attempts: 0,
        idempotencyKey: expect.stringMatching(UUID_V4) as string,
      });
      expect(retried.idempotencyKey).not.toBe(message.idempotencyKey);
      expect(messages.rows).toEqual([retried]);
      // Con otro plazo: el del primer envío pudo vencer.
      expect(queue.enqueue.mock.calls).toEqual([
        [
          {
            idempotencyKey: retried.idempotencyKey,
            to: TO,
            template: 'welcome',
            templateVersion: 1,
            variables: welcome.variables,
          },
        ],
      ]);
      expect(queue.jobs.has(`tenant-a/${retried.idempotencyKey}`)).toBe(true);
    });

    it('un aviso tardío del envío anterior no cambia el reintento', async () => {
      const message = await failedMessage();
      const retried = await sender.retry(message);
      for (const late of [
        toAttempted(5),
        toFailed({ attempts: 5, retryable: true, failureReason: 'network' }),
      ]) {
        await expect(
          messages.transition('tenant-a', message.idempotencyKey, late),
        ).resolves.toBeNull();
      }
      expect(messages.rows).toEqual([retried]);
    });

    it.each<[string, Partial<NotificationMessageRecord>]>([
      ['queued', { status: 'queued' }],
      ['sent', { status: 'sent' }],
      ['delivered', { status: 'delivered' }],
      ['failed no reintentable', { retryable: false }],
    ])('409 si está %s', async (_name, state) => {
      const message = { ...(await failedMessage()), ...state };
      await expect(sender.retry(message)).rejects.toMatchObject(conflict);
      expect(messages.transition).not.toHaveBeenCalled();
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it.each<[string, (job: EmailJobPayload) => EmailJobPayload | undefined]>([
      ['el job ya no existe', () => undefined],
      [
        'sus secretos ya se borraron',
        (job) => ({ ...job, secretsRemoved: true }),
      ],
      ['tenía secretos', (job) => ({ ...job, secrets: { otp: OTP } })],
      [
        'la plantilla ya no admite sus datos',
        (job) => ({ ...job, templateVersion: 99 }),
      ],
    ])('409 si %s', async (_name, change) => {
      const message = await failedMessage();
      const key = `tenant-a/${message.idempotencyKey}`;
      const job = change(queue.jobs.get(key)!);
      if (job) queue.jobs.set(key, job);
      else queue.jobs.delete(key);
      await expect(sender.retry(message)).rejects.toMatchObject(conflict);
      expect(messages.rows).toEqual([message]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('409 si el usuario desactivó el tipo después', async () => {
      const message = await failedMessage();
      optOut('welcome');
      await expect(sender.retry(message)).rejects.toMatchObject(conflict);
      expect(messages.rows).toEqual([message]);
    });

    it('de dos reintentos a la vez, uno encola y el otro da 409', async () => {
      const message = await failedMessage();
      const results = await Promise.allSettled([
        sender.retry(message),
        sender.retry(message),
      ]);
      expect(results.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(results).toContainEqual({
        status: 'rejected',
        reason: expect.objectContaining(conflict) as Error,
      });
      expect(queue.enqueue).toHaveBeenCalledTimes(1);
    });

    it('si falla la cola vuelve a su estado, y se puede reintentar', async () => {
      const message = await failedMessage();
      queue.enqueue.mockRejectedValueOnce(new Error('caída'));
      await expect(sender.retry(message)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(messages.rows).toEqual([message]);
      await expect(sender.retry(message)).resolves.toMatchObject({
        status: 'queued',
      });
    });

    it('503 si no se puede leer la cola, sin tocar el mensaje', async () => {
      const message = await failedMessage();
      queue.find.mockRejectedValueOnce(new Error('caída'));
      await expect(sender.retry(message)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(messages.rows).toEqual([message]);
    });
  });

  describe('transiciones', () => {
    const at = new Date('2026-12-31T12:01:00.000Z');
    const success = {
      provider: 'resend',
      providerMessageId: 'email-1',
      attempts: 1,
      sentAt: at,
    };
    const STATUSES: MessageStatus[] = ['queued', 'sent', 'delivered', 'failed'];

    it.each<[string, MessageTransition, MessageStatus[], object]>([
      ['intento', toAttempted(2), ['queued'], { attempts: 2 }],
      [
        'enviado',
        toSent(success),
        ['queued', 'failed'],
        { ...success, status: 'sent', retryable: false, failureReason: null },
      ],
      [
        'entregado',
        toDelivered(at),
        ['sent'],
        { status: 'delivered', deliveredAt: at },
      ],
      [
        'fallido',
        toFailed({ attempts: 5, retryable: true, failureReason: 'timeout' }),
        ['queued'],
        {
          status: 'failed',
          attempts: 5,
          retryable: true,
          failureReason: 'timeout',
        },
      ],
    ])('%s: solo desde %3$s', async (_name, transition, allowed, changes) => {
      for (const status of STATUSES) {
        const message = { ...(await send(welcome)), status };
        messages.rows = [message];
        await messages.transition(
          'tenant-a',
          message.idempotencyKey,
          transition,
        );
        expect(messages.rows).toEqual([
          allowed.includes(status) ? { ...message, ...changes } : message,
        ]);
      }
    });
  });
});
