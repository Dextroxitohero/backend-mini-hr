import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { JsonLogger, RequestContext } from '@app/common';
import { EmailJobQueue, parseEmailRequest } from './email-queue';
import type { StoredEmailJob } from './email-queue';
import type { EmailJobPayload, EmailJobRequest } from './email-job';
import {
  MessageRepository,
  toAttempted,
  toDelivered,
  toFailed,
  toSent,
  toUndelivered,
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
      { from, failureReason, changes }: MessageTransition,
    ): Promise<NotificationMessageRecord | null> => {
      this.beforeTransition();
      const index = this.rows.findIndex(
        (r) =>
          r.tenantId === tenantId &&
          r.idempotencyKey === key &&
          from.includes(r.status) &&
          (failureReason === undefined || r.failureReason === failureReason),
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
  /** Los que fallaron del todo: solo esos se pueden reintentar o descartar. */
  readonly failed = new Set<string>();

  readonly enqueue = jest.fn((request: EmailJobRequest) => {
    const id = `${RequestContext.current()?.tenantId}/${request.idempotencyKey}`;
    // Como BullMQ: una clave que ya tiene job no crea otro.
    if (!this.jobs.has(id)) this.jobs.set(id, parseEmailRequest(request));
    return Promise.resolve();
  });

  readonly find = jest.fn(
    (tenantId: string, key: string): Promise<StoredEmailJob | null> => {
      const id = `${tenantId}/${key}`;
      const payload = this.jobs.get(id);
      return Promise.resolve(
        payload ? { failed: this.failed.has(id), payload } : null,
      );
    },
  );

  readonly discard = jest.fn((tenantId: string, key: string) => {
    const id = `${tenantId}/${key}`;
    if (this.failed.delete(id)) this.jobs.delete(id);
    return Promise.resolve();
  });

  /** Redis guarda el job, pero la respuesta se pierde. */
  loseNextResponse(): void {
    const store = this.enqueue.getMockImplementation()!;
    this.enqueue.mockImplementationOnce(async (request) => {
      await store(request);
      throw new Error('Connection is closed.');
    });
  }
}

/** Como el de ioredis: cita los datos en el mensaje y en `command`. */
const redisError = () =>
  Object.assign(new Error(`HSET ${OTP} ${TO}`), {
    command: { name: 'evalsha', args: [OTP, TO] },
  });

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
        retryOf: null,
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

    it.each([undefined, 'no válido'])(
      'con requestId de contexto %p, el job y los avisos comparten uno nuevo',
      async (incoming) => {
        let enqueued: string | undefined;
        queue.enqueue.mockImplementationOnce(() => {
          enqueued = RequestContext.requestId();
          return Promise.reject(new Error('caído'));
        });
        const attempt = () => sender.send(welcome);
        await expect(
          incoming === undefined
            ? attempt()
            : RequestContext.run({ requestId: incoming }, attempt),
        ).rejects.toThrow();
        expect(enqueued).toMatch(UUID_V4);
        const entries = lines.map(
          (line) => JSON.parse(line) as Record<string, unknown>,
        );
        expect(entries.map((entry) => entry.msg)).toEqual([
          'No se pudo encolar un mensaje',
        ]);
        expect(entries[0].requestId).toBe(enqueued);
        expect(lines.join()).not.toContain('no válido');
      },
    );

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
      queue.enqueue.mockRejectedValue(redisError());
      const error: unknown = await sender
        .send(welcome)
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect((error as Error).cause).toBeUndefined();
      expect(messages.rows).toMatchObject([
        { status: 'failed', retryable: false, failureReason: 'enqueue_failed' },
      ]);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({
        msg: 'No se pudo encolar un mensaje',
        messageId: messages.rows[0].id,
        errorName: 'Error',
        code: 'HSET',
      });
      for (const text of [OTP, TO, 'evalsha', 'stack', __filename]) {
        expect(lines[0]).not.toContain(text);
      }
    });

    it.each([
      [Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
      [new Error('OOM command not allowed'), 'OOM'],
      [new Error('Connection is closed.'), undefined],
      [Object.assign(new Error('x'), { code: OTP }), undefined],
    ])(
      'del error de la cola solo registra el código (%#)',
      async (error, code) => {
        queue.enqueue.mockRejectedValue(error);
        await expect(sender.send(welcome)).rejects.toThrow();
        const entry = JSON.parse(lines[0]) as Record<string, unknown>;
        expect(entry.code).toBe(code);
        expect(entry).not.toHaveProperty('failedReason');
      },
    );

    it('si solo se pierde la respuesta de la cola, el mensaje sigue queued', async () => {
      queue.loseNextResponse();
      const message = await send(otp);
      expect(messages.rows).toEqual([message]);
      expect(message.status).toBe('queued');
      expect(lines).toHaveLength(1);
      expect(lines.join()).not.toContain(OTP);
    });

    it('si tampoco se puede marcar como failed, lo registra y responde 503', async () => {
      queue.enqueue.mockRejectedValue(new Error('caída'));
      messages.transition.mockRejectedValue(new Error('caído'));
      await expect(sender.send(welcome)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(lines).toHaveLength(2);
    });

    it.each(['req-1', 'no válido'])(
      'con requestId de contexto %p, los avisos conservan el tenant del contexto',
      async (requestId) => {
        queue.enqueue.mockRejectedValue(new Error('caída'));
        messages.transition.mockRejectedValue(new Error('caído'));
        await expect(
          RequestContext.run({ requestId, tenantId: 'tenant-a' }, () =>
            sender.send(welcome),
          ),
        ).rejects.toThrow();
        expect(
          lines.map((line) => JSON.parse(line) as Record<string, unknown>),
        ).toMatchObject([
          { msg: 'No se pudo encolar un mensaje', tenantId: 'tenant-a' },
          {
            msg: 'Mensaje sin encolar que sigue queued',
            tenantId: 'tenant-a',
          },
        ]);
      },
    );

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
      queue.failed.add(`tenant-a/${idempotencyKey}`);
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
        retryOf: message.idempotencyKey,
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

    it('409 si el job no falló: aún puede enviarse, o ya se envió', async () => {
      const message = await failedMessage();
      queue.failed.clear();
      await expect(sender.retry(message)).rejects.toMatchObject(conflict);
      expect(messages.rows).toEqual([message]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it.each([
      ['como lo deja el aviso', false],
      ['aunque constara como reintentable', true],
    ])('409 si rebotó, %s (F-6)', async (_name, retryable) => {
      await send(welcome);
      const bounced: NotificationMessageRecord = {
        ...messages.rows[0],
        status: 'failed',
        retryable,
        failureReason: 'bounced',
      };
      messages.rows = [bounced];
      queue.enqueue.mockClear();
      await expect(sender.retry(bounced)).rejects.toMatchObject(conflict);
      expect(messages.rows).toEqual([bounced]);
      expect(queue.enqueue).not.toHaveBeenCalled();
    });

    it('descarta el envío anterior y su entrada de la DLQ, después de encolar', async () => {
      const message = await failedMessage();
      await sender.retry(message);
      expect(queue.discard.mock.calls).toEqual([
        ['tenant-a', message.idempotencyKey],
      ]);
      expect(queue.enqueue.mock.invocationCallOrder[0]).toBeLessThan(
        queue.discard.mock.invocationCallOrder[0],
      );
    });

    it('si no se puede descartar, el reintento sale igual y se registra', async () => {
      const message = await failedMessage();
      queue.discard.mockRejectedValueOnce(redisError());
      await expect(sender.retry(message)).resolves.toMatchObject({
        status: 'queued',
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('No se pudo descartar');
      expect(lines[0]).not.toContain(TO);
    });

    describe('descarte que falló en el reintento anterior (F-1)', () => {
      /** K0 sigue en la DLQ y el reintento, K1, también falló. */
      async function undiscarded() {
        const first = await failedMessage();
        queue.discard.mockRejectedValueOnce(new Error('caída'));
        const { idempotencyKey } = await sender.retry(first);
        queue.failed.add(`tenant-a/${idempotencyKey}`);
        const second = await messages.transition(
          'tenant-a',
          idempotencyKey,
          toFailed({ attempts: 5, retryable: true, failureReason: 'network' }),
        );
        expect(queue.jobs.has(`tenant-a/${first.idempotencyKey}`)).toBe(true);
        queue.enqueue.mockClear();
        return { first, second: second! };
      }

      it('el siguiente descarta los dos envíos: no queda nada que repetir', async () => {
        const { second } = await undiscarded();
        const third = await sender.retry(second);
        expect([...queue.jobs.keys()]).toEqual([
          `tenant-a/${third.idempotencyKey}`,
        ]);
        expect(queue.failed.size).toBe(0);
      });

      it('si vuelve a fallar: 503 sin perder la referencia, y luego se puede', async () => {
        const { first, second } = await undiscarded();
        queue.discard.mockRejectedValueOnce(new Error('caída'));
        await expect(sender.retry(second)).rejects.toMatchObject({
          code: 'SERVICE_UNAVAILABLE',
        });
        expect(messages.rows).toEqual([second]);
        expect(second.retryOf).toBe(first.idempotencyKey);
        expect(queue.enqueue).not.toHaveBeenCalled();
        await sender.retry(second);
        expect(queue.jobs.has(`tenant-a/${first.idempotencyKey}`)).toBe(false);
      });
    });

    describe('cola que falla al reintentar', () => {
      const unavailable = { code: 'SERVICE_UNAVAILABLE' };

      it('sin llegar a la cola: 503, y el siguiente repite la misma clave', async () => {
        const message = await failedMessage();
        queue.enqueue.mockRejectedValueOnce(new Error('caída'));
        await expect(sender.retry(message)).rejects.toMatchObject(unavailable);
        const [pending] = messages.rows;
        expect(pending).toMatchObject({
          status: 'failed',
          retryable: true,
          failureReason: 'enqueue_failed',
          retryOf: message.idempotencyKey,
        });
        expect(pending.idempotencyKey).not.toBe(message.idempotencyKey);
        // Es la única copia de los datos.
        expect(queue.discard).not.toHaveBeenCalled();

        await expect(sender.retry(pending)).resolves.toEqual({
          ...pending,
          status: 'queued',
          retryable: false,
          failureReason: null,
        });
        expect([...queue.jobs.keys()]).toEqual([
          `tenant-a/${pending.idempotencyKey}`,
        ]);
      });

      it('respuesta perdida, con el job en la cola: 202 y un solo job', async () => {
        const message = await failedMessage();
        queue.loseNextResponse();
        const retried = await sender.retry(message);
        expect(messages.rows).toEqual([retried]);
        expect([...queue.jobs.keys()]).toEqual([
          `tenant-a/${retried.idempotencyKey}`,
        ]);
        await expect(sender.retry(messages.rows[0])).rejects.toMatchObject(
          conflict,
        );
      });

      /** Se pierde la respuesta y Redis sigue caído: no se sabe si llegó. */
      async function unknownResult() {
        const message = await failedMessage();
        queue.loseNextResponse();
        queue.find
          .mockImplementationOnce(queue.find.getMockImplementation()!)
          .mockRejectedValueOnce(new Error('caída'));
        await expect(sender.retry(message)).rejects.toMatchObject(unavailable);
        queue.enqueue.mockClear();
        return { message, pending: messages.rows[0] };
      }

      it('si llegó, otro reintento no lo duplica y su envío consta', async () => {
        const { message, pending } = await unknownResult();
        expect(queue.jobs.has(`tenant-a/${pending.idempotencyKey}`)).toBe(true);
        await expect(sender.retry(pending)).rejects.toMatchObject(conflict);
        expect(queue.enqueue).not.toHaveBeenCalled();
        // El que sustituyó ya no se puede repetir desde la DLQ.
        expect(queue.jobs.has(`tenant-a/${message.idempotencyKey}`)).toBe(
          false,
        );
        await messages.transition(
          'tenant-a',
          pending.idempotencyKey,
          toSent({
            provider: 'resend',
            providerMessageId: 'email-1',
            attempts: 1,
            sentAt: NOW,
          }),
        );
        expect(messages.rows[0]).toMatchObject({
          id: message.id,
          status: 'sent',
        });
      });

      /** K1 no llegó a la cola: el siguiente reintento repite su clave. */
      async function pendingMessage() {
        const message = await failedMessage();
        queue.enqueue.mockRejectedValueOnce(new Error('caída'));
        await expect(sender.retry(message)).rejects.toMatchObject(unavailable);
        queue.enqueue.mockClear();
        return messages.rows[0];
      }
      /** Falla el envío de K1, con lo que escribe el Worker. */
      const failSend = ({ idempotencyKey }: NotificationMessageRecord) => {
        queue.failed.add(`tenant-a/${idempotencyKey}`);
        const index = messages.rows.findIndex(
          (r) => r.idempotencyKey === idempotencyKey && r.status === 'queued',
        );
        if (index < 0) return;
        messages.rows[index] = {
          ...messages.rows[index],
          status: 'failed',
          retryable: false,
          failureReason: 'rejected',
          attempts: 1,
        };
      };

      it('dos solapados: el segundo no revive un envío que ya falló (F-2)', async () => {
        const pending = await pendingMessage();
        // El primero completa su envío, fallido, justo antes de que escriba el
        // segundo, que ya había leído la cola.
        messages.beforeTransition = () => {
          messages.beforeTransition = () => undefined;
          messages.rows = [
            { ...pending, status: 'queued', failureReason: null },
          ];
          queue.jobs.set(
            `tenant-a/${pending.idempotencyKey}`,
            queue.jobs.get(`tenant-a/${pending.retryOf}`)!,
          );
          failSend(pending);
        };
        await expect(sender.retry(pending)).rejects.toMatchObject(conflict);
        expect(messages.rows).toMatchObject([
          {
            status: 'failed',
            failureReason: 'rejected',
            retryable: false,
            attempts: 1,
          },
        ]);
        expect(queue.enqueue).not.toHaveBeenCalled();
      });

      it.each([
        ['encola', false],
        ['pierde la respuesta', true],
      ])(
        'la clave repetida ya tenía un job fallido y el reintento %s: 409 y failed, no queued (F-2)',
        async (_name, lost) => {
          const pending = await pendingMessage();
          // El job sí había llegado, y falló con el mensaje en enqueue_failed.
          messages.beforeTransition = () => {
            messages.beforeTransition = () => undefined;
            queue.jobs.set(
              `tenant-a/${pending.idempotencyKey}`,
              queue.jobs.get(`tenant-a/${pending.retryOf}`)!,
            );
            failSend(pending);
          };
          if (lost) queue.loseNextResponse();
          await expect(sender.retry(pending)).rejects.toMatchObject(conflict);
          expect(messages.rows).toMatchObject([
            {
              status: 'failed',
              retryable: true,
              failureReason: 'enqueue_failed',
            },
          ]);
          // El siguiente ya ve el job fallido y usa otra clave.
          const next = await sender.retry(messages.rows[0]);
          expect(next.idempotencyKey).not.toBe(pending.idempotencyKey);
          expect(queue.jobs.has(`tenant-a/${next.idempotencyKey}`)).toBe(true);
        },
      );

      it('si no se puede saber si la clave repetida falló: 503 y failed (F-2)', async () => {
        const pending = await pendingMessage();
        const find = queue.find.getMockImplementation()!;
        queue.find
          .mockImplementationOnce(find)
          .mockImplementationOnce(find)
          .mockRejectedValueOnce(new Error('caída'));
        await expect(sender.retry(pending)).rejects.toMatchObject(unavailable);
        expect(messages.rows[0]).toMatchObject({
          status: 'failed',
          failureReason: 'enqueue_failed',
        });
      });

      it('si llegó y también falló, se reintenta con otra clave', async () => {
        const { pending } = await unknownResult();
        queue.failed.add(`tenant-a/${pending.idempotencyKey}`);
        const retried = await sender.retry(pending);
        expect(retried.retryOf).toBe(pending.idempotencyKey);
        expect([...queue.jobs.keys()]).toEqual([
          `tenant-a/${retried.idempotencyKey}`,
        ]);
      });
    });

    it('sin job, solo un enqueue_failed recurre al envío anterior', async () => {
      const first = await failedMessage();
      const { idempotencyKey } = await sender.retry(first);
      queue.jobs.set(
        `tenant-a/${first.idempotencyKey}`,
        queue.jobs.get(`tenant-a/${idempotencyKey}`)!,
      );
      queue.failed.add(`tenant-a/${first.idempotencyKey}`);
      queue.jobs.delete(`tenant-a/${idempotencyKey}`);
      const message = await messages.transition(
        'tenant-a',
        idempotencyKey,
        toFailed({ attempts: 5, retryable: true, failureReason: 'network' }),
      );
      await expect(sender.retry(message!)).rejects.toMatchObject(conflict);
    });

    it('503 si no se puede leer la cola, sin tocar el mensaje', async () => {
      const message = await failedMessage();
      queue.find.mockRejectedValueOnce(redisError());
      await expect(sender.retry(message)).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
      });
      expect(messages.rows).toEqual([message]);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('No se pudo usar la cola');
      for (const text of [OTP, TO, 'evalsha', 'stack']) {
        expect(lines[0]).not.toContain(text);
      }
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
      [
        'no entregado',
        toUndelivered('bounced'),
        ['queued', 'sent'],
        { status: 'failed', retryable: false, failureReason: 'bounced' },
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
