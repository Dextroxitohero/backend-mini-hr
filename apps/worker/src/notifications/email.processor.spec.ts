import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import type { DefaultJobOptions, JobsOptions, Queue } from 'bullmq';
import { JsonLogger, RequestContext } from '@app/common';
import {
  CodeTemplateRenderer,
  EMAIL_QUEUE,
  EmailQueueProducer,
  EmailSendError,
  EmailSender,
  EmailTemplateRenderer,
  MessageStatusWriter,
  NullEmailSender,
  ResendEmailSender,
  emailJobOptions,
  emailMessageKey,
} from '@app/notifications';
import type {
  EmailJobRequest,
  EmailMessage,
  EmailSendErrorCode,
  EmailSendResult,
  EmailTemplateRequest,
  MessageTransition,
  NotificationMessageRecord,
  RenderedEmail,
} from '@app/notifications';
import { DeadLetterQueue, wrapJobData } from '@app/queue';
import type { DeadLetterPayload } from '@app/queue';
import { DiscardingMessageStatusWriter } from './discarding-message-status.writer';
import { EmailProcessor } from './email.processor';
import { removeSecrets } from './remove-secrets';

const OTP = randomBytes(8).toString('hex');
const TO = 'persona.privada@example.invalid';
const TTL_MS = 900_000;
const RETENTION_MS = 14 * 86_400_000;
const CONTEXT = { requestId: 'req-correo-1', tenantId: 'tenant-1' };
const welcome: EmailJobRequest = {
  idempotencyKey: randomUUID(),
  to: TO,
  template: 'welcome',
  templateVersion: 1,
  variables: {
    firstName: 'Ana',
    companyName: 'Empresa',
    loginUrl: 'https://app.example.invalid/login',
  },
};
const instant = (ms: number) => new Date(ms).toISOString();
const otpEmail: EmailJobRequest = {
  ...welcome,
  idempotencyKey: randomUUID(),
  template: 'otp',
  variables: { firstName: 'Ana' },
  secrets: { otp: OTP },
  expiresAt: instant(Date.now() + TTL_MS),
};
/** Id del job (y clave del proveedor) en el tenant de `CONTEXT`. */
const idOf = (request: EmailJobRequest) =>
  emailMessageKey(CONTEXT.tenantId, request.idempotencyKey);
const SENT: EmailSendResult = {
  providerMessageId: 'email-1',
  simulated: false,
};

type StoredJob = Job & {
  stacktrace: string[];
  state: 'waiting' | 'completed' | 'failed';
};
type RetryDecision = (
  this: unknown,
  error: Error,
) => Promise<[boolean, number]>;

/** Decisión real de BullMQ: si reintenta y con qué espera. */
const { shouldRetryJob } = Job.prototype as unknown as {
  shouldRetryJob: RetryDecision;
};

/** Cola en memoria con la deduplicación por `jobId` de BullMQ. */
function memoryQueue(name: string, defaults: DefaultJobOptions = {}) {
  const jobs = new Map<string, StoredJob>();
  const queue = {
    name,
    add: jest.fn((jobName: string, data: unknown, opts: JobsOptions) => {
      const id = opts.jobId!;
      if (!jobs.has(id)) {
        const job = {
          id,
          name: jobName,
          queueName: name,
          // Como en Redis: lo guardado no comparte referencias.
          data: structuredClone(data),
          opts: { ...defaults, ...opts },
          timestamp: opts.timestamp ?? Date.now(),
          attemptsMade: 0,
          stacktrace: [] as string[],
          state: 'waiting',
          updateData(next: unknown) {
            this.data = structuredClone(next);
            return Promise.resolve();
          },
          remove: () => Promise.resolve(void jobs.delete(id)),
          isFailed: () => Promise.resolve(jobs.get(id)?.state === 'failed'),
        };
        jobs.set(id, job as unknown as StoredJob);
      }
      return Promise.resolve(jobs.get(id));
    }),
    getJob: (id: string) => Promise.resolve(jobs.get(id)),
    getWaiting: () => Promise.resolve([...jobs.values()]),
    getFailed: () =>
      Promise.resolve([...jobs.values()].filter((j) => j.state === 'failed')),
    getFailedCount: () => Promise.resolve(jobs.size),
    clean: (grace: number) => {
      const old = [...jobs.values()].filter(
        ({ timestamp }) => timestamp <= Date.now() - grace,
      );
      for (const { id } of old) jobs.delete(id!);
      return Promise.resolve(old.map(({ id }) => id!));
    },
  };
  return { jobs, queue: queue as typeof queue & Queue };
}

class FakeSender extends EmailSender {
  readonly provider = 'fake';
  readonly send = jest.fn<Promise<EmailSendResult>, [EmailMessage]>(() =>
    Promise.resolve(SENT),
  );
}

type StoredMessage = Pick<
  NotificationMessageRecord,
  'tenantId' | 'idempotencyKey' | 'status' | 'retryable' | 'attempts'
> &
  Partial<NotificationMessageRecord>;

/** Registro en memoria: solo existe en este spec. */
class InMemoryMessages extends MessageStatusWriter {
  readonly rows: StoredMessage[] = [];
  /** Escrituras que fallan antes de volver a funcionar. */
  failures = 0;

  seed(request: EmailJobRequest, tenantId = CONTEXT.tenantId): void {
    this.rows.push({
      tenantId,
      idempotencyKey: request.idempotencyKey,
      status: 'queued',
      retryable: false,
      attempts: 0,
    });
  }

  readonly transition = jest.fn(
    (tenantId: string, key: string, { from, changes }: MessageTransition) => {
      if (this.failures > 0) {
        this.failures -= 1;
        return Promise.reject(new Error(`caído: ${TO} ${OTP}`));
      }
      const row = this.rows.find(
        (r) =>
          r.tenantId === tenantId &&
          r.idempotencyKey === key &&
          from.includes(r.status),
      );
      if (!row) return Promise.resolve(null);
      Object.assign(row, changes);
      return Promise.resolve(row as NotificationMessageRecord);
    },
  );
}

class FakeRenderer extends EmailTemplateRenderer {
  readonly render = jest.fn<RenderedEmail, [EmailTemplateRequest]>(
    ({ template, templateVersion, variables, secrets }) => {
      const text = Object.values({ ...variables, ...secrets }).join(' ');
      return {
        subject: `${template} v${templateVersion}`,
        html: `<p>${text}</p>`,
        text,
      };
    },
  );
}

describe('EmailProcessor', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
      }),
    );
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  function setup(
    sender: EmailSender = new FakeSender(),
    renderer: EmailTemplateRenderer = new FakeRenderer(),
  ) {
    const email = memoryQueue(
      EMAIL_QUEUE,
      emailJobOptions({ attempts: 5, backoffMs: 5_000 }),
    );
    const dlq = memoryQueue(`${EMAIL_QUEUE}.dlq`);
    const messages = new InMemoryMessages();
    const processor = new EmailProcessor(
      dlq.queue,
      sender,
      renderer,
      messages,
      RETENTION_MS,
      email.queue,
    );
    const producer = new EmailQueueProducer(email.queue, {
      ttlMs: TTL_MS,
      deadLetter: new DeadLetterQueue(dlq.queue),
    });
    const enqueue = (request: EmailJobRequest, tenantId = CONTEXT.tenantId) =>
      RequestContext.run({ ...CONTEXT, tenantId }, () =>
        producer.enqueue(request),
      );

    /** Un job que no pasó por la validación de `EmailQueueProducer`. */
    const inject = (request: EmailJobRequest) =>
      email.queue.add(
        'send-email',
        wrapJobData(
          { expiresAt: instant(Date.now() + TTL_MS), ...request },
          CONTEXT,
        ),
        { jobId: idOf(request) },
      );

    /** Un intento, con lo que BullMQ guarda y los eventos que emite. */
    async function attempt(job: StoredJob): Promise<number | undefined> {
      let result: EmailSendResult | undefined;
      const failure = await processor.process(job).then(
        (value) => void (result = value),
        (error: unknown) => error as Error,
      );
      if (result) {
        job.attemptsMade += 1;
        job.state = 'completed';
        await processor.onCompleted(job, result);
        return undefined;
      }
      if (!failure) throw new Error('sin resultado');
      job.failedReason = failure.message;
      job.stacktrace.push(failure.stack ?? '');
      const [retry, delay] = await shouldRetryJob.call(
        { queue: { opts: {} }, attemptsMade: job.attemptsMade, opts: job.opts },
        failure,
      );
      job.attemptsMade += 1;
      if (!retry) {
        job.state = 'failed';
        job.finishedOn = Date.now();
      }
      await processor.onFailed(job, failure);
      return retry ? delay : undefined;
    }

    /** Procesa hasta que termina; devuelve el job y las esperas. */
    async function run(id: string) {
      const job = email.jobs.get(id)!;
      const delays: number[] = [];
      for (
        let delay = await attempt(job);
        delay !== undefined;
        delay = await attempt(job)
      ) {
        delays.push(delay);
      }
      return { job, delays };
    }

    async function deliver(request: EmailJobRequest) {
      await enqueue(request);
      return run(idOf(request));
    }
    const deadLetters = () =>
      [...dlq.jobs.values()].map((job) => job.data as DeadLetterPayload);
    return {
      email,
      dlq,
      messages,
      processor,
      producer,
      inject,
      enqueue,
      attempt,
      run,
      deliver,
      deadLetters,
    };
  }

  /** Remitente que falla con cada error y después envía. */
  function failing(...errors: unknown[]): FakeSender {
    const sender = new FakeSender();
    for (const error of errors) sender.send.mockRejectedValueOnce(error);
    return sender;
  }

  describe('envío', () => {
    it('envía el correo generado de la plantilla con la clave idempotente', async () => {
      const sender = new FakeSender();
      const renderer = new FakeRenderer();
      const { deliver, dlq } = setup(sender, renderer);
      const { job, delays } = await deliver(otpEmail);

      expect(renderer.render).toHaveBeenCalledWith({
        template: 'otp',
        templateVersion: 1,
        variables: { firstName: 'Ana' },
        secrets: { otp: OTP },
      });
      expect(sender.send).toHaveBeenCalledWith({
        to: TO,
        subject: 'otp v1',
        html: `<p>Ana ${OTP}</p>`,
        text: `Ana ${OTP}`,
        idempotencyKey: idOf(otpEmail),
      });
      expect(job.state).toBe('completed');
      expect(delays).toEqual([]);
      expect(dlq.jobs.size).toBe(0);
    });

    it('una versión de plantilla que no existe falla sin reintentos y sin enviar', async () => {
      const sender = new FakeSender();
      const { inject, run } = setup(sender, new CodeTemplateRenderer());
      await inject({ ...welcome, templateVersion: 2 });
      const { job } = await run(idOf(welcome));
      expect(job.attemptsMade).toBe(1);
      expect(job.failedReason).toMatch(/^template_unavailable:/);
      expect(sender.send).not.toHaveBeenCalled();
    });
  });

  describe('reintentos', () => {
    it('reintenta un fallo temporal con backoff exponencial y el mismo mensaje', async () => {
      const sender = failing(
        new EmailSendError('network'),
        new EmailSendError('rate_limited', { status: 429 }),
      );
      const { deliver, dlq } = setup(sender);
      const { job, delays } = await deliver(welcome);
      expect(delays).toEqual([5_000, 10_000]);
      expect(job.state).toBe('completed');
      expect(sender.send).toHaveBeenCalledTimes(3);
      const [first, ...others] = sender.send.mock.calls;
      for (const call of others) expect(call).toEqual(first);
      expect(dlq.jobs.size).toBe(0);
    });

    it('al agotar los intentos pasa una vez a la DLQ con su contexto', async () => {
      const sender = new FakeSender();
      sender.send.mockRejectedValue(
        new EmailSendError('provider_unavailable', { status: 503 }),
      );
      const { deliver, deadLetters } = setup(sender);
      const { job, delays } = await deliver(welcome);
      expect(delays).toEqual([5_000, 10_000, 20_000, 40_000]);
      expect(sender.send).toHaveBeenCalledTimes(5);
      expect(job.state).toBe('failed');
      expect(deadLetters()).toEqual([
        expect.objectContaining({
          ...CONTEXT,
          originalJobId: idOf(welcome),
          attemptsMade: 5,
          maxAttempts: 5,
          failedReason: expect.stringMatching(
            /^provider_unavailable:.*HTTP 503/,
          ) as string,
        }),
      ]);
    });

    it('un error que no es EmailSendError también se reintenta', async () => {
      const { deliver } = setup(failing(new TypeError('x')));
      const { job, delays } = await deliver(welcome);
      expect(delays).toEqual([5_000]);
      expect(job.failedReason).toBe(
        'unexpected: Error inesperado al enviar el correo (TypeError)',
      );
      expect(job.state).toBe('completed');
    });
  });

  describe('matriz de reintentos (BE-07-011)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });
    const RETRIES = [5_000, 10_000, 20_000, 40_000];
    const always = (code: EmailSendErrorCode) => () => {
      const sender = new FakeSender();
      sender.send.mockRejectedValue(new EmailSendError(code));
      return sender;
    };

    interface Case {
      readonly name: string;
      readonly sender: () => EmailSender;
      readonly code: EmailSendErrorCode;
      /** Esperas entre intentos; ninguna si es definitivo al primero. */
      readonly delays: readonly number[];
      readonly retryable: boolean;
      /** Cuánto pasa entre encolar y procesar. */
      readonly elapsed?: number;
    }
    const CASES: Case[] = [
      ...(
        [
          'network',
          'timeout',
          'rate_limited',
          'provider_unavailable',
          'in_progress',
          'invalid_response',
          'unexpected',
        ] as const
      ).map((code) => ({
        name: `reintentable: ${code}`,
        sender: always(code),
        code,
        delays: RETRIES,
        retryable: true,
      })),
      ...(
        [
          'configuration',
          'rejected',
          'invalid_recipient',
          'invalid_message',
        ] as const
      ).map((code) => ({
        name: `permanente: ${code}`,
        sender: always(code),
        code,
        delays: [],
        retryable: false,
      })),
      {
        name: 'cuota agotada',
        sender: always('quota_exceeded'),
        code: 'quota_exceeded',
        delays: [],
        retryable: false,
      },
      {
        name: 'adaptador nulo',
        sender: () => new NullEmailSender(),
        code: 'provider_unavailable',
        delays: [],
        retryable: false,
      },
      {
        name: 'caducado',
        sender: () => new FakeSender(),
        code: 'expired',
        delays: [],
        retryable: false,
        elapsed: TTL_MS,
      },
    ];

    describe.each([
      ['sin secretos', welcome, true],
      ['con secretos', otpEmail, false],
    ])('%s', (_kind, request, repeatable) => {
      it.each(CASES)(
        '$name',
        async ({ sender, code, delays, retryable, elapsed = 0 }) => {
          const now = Date.now();
          const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
          const { enqueue, run, messages, deadLetters } = setup(sender());
          messages.seed(request);
          await enqueue({ ...request, expiresAt: instant(now + TTL_MS) });
          clock.mockReturnValue(now + elapsed);
          const result = await run(idOf(request));

          expect(result.delays).toEqual(delays);
          expect(result.job.state).toBe('failed');
          expect(result.job.failedReason).toMatch(new RegExp(`^${code}:`));
          expect(deadLetters()).toHaveLength(1);
          expect(messages.rows).toMatchObject([
            {
              status: 'failed',
              failureReason: code,
              attempts: delays.length + 1,
              // Sin sus secretos, ya borrados, nunca se repite.
              retryable: retryable && repeatable,
            },
          ]);
          const stored = JSON.stringify([result.job, deadLetters(), lines]);
          expect(stored).not.toContain(OTP);
        },
      );
    });
  });

  describe('fallos sin reintento', () => {
    it.each<EmailSendErrorCode>([
      'rejected',
      'configuration',
      'invalid_recipient',
      'quota_exceeded',
    ])('%s falla al primer intento y pasa a la DLQ', async (code) => {
      const sender = failing(new EmailSendError(code));
      const { deliver, deadLetters } = setup(sender);
      const { job, delays } = await deliver(welcome);
      expect(delays).toEqual([]);
      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(job.state).toBe('failed');
      expect(deadLetters()).toHaveLength(1);
      expect(deadLetters()[0].failedReason).toMatch(new RegExp(`^${code}:`));
    });

    it.each([
      ['daily_quota_exceeded', 1, 'quota_exceeded'],
      ['monthly_quota_exceeded', 1, 'quota_exceeded'],
      ['rate_limit_exceeded', 5, 'rate_limited'],
    ])('429 %s de Resend: %i intento(s)', async (name, attempts, code) => {
      const fetch = jest.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ name }), { status: 429 }),
        ),
      );
      const { deliver } = setup(
        new ResendEmailSender({
          apiKey: `re_${randomBytes(16).toString('hex')}`,
          from: 'no-reply@example.invalid',
          fetch,
        }),
      );
      const { job } = await deliver(welcome);
      expect(fetch).toHaveBeenCalledTimes(attempts);
      expect(job.failedReason).toMatch(new RegExp(`^${code}:.*HTTP 429`));
    });

    it('el adaptador nulo no cuenta como enviado', async () => {
      const { deliver, deadLetters } = setup(new NullEmailSender());
      const { job, delays } = await deliver(welcome);
      expect(delays).toEqual([]);
      expect(job.state).toBe('failed');
      expect(job.failedReason).toMatch(/^provider_unavailable:/);
      expect(deadLetters()).toHaveLength(1);
    });

    it('unos datos no válidos no llegan a la plantilla ni al proveedor', async () => {
      const sender = new FakeSender();
      const renderer = new FakeRenderer();
      const { email, run, deadLetters } = setup(sender, renderer);
      await email.queue.add('send-email', { otp: OTP }, { jobId: 'ajeno' });
      const { job } = await run('ajeno');
      expect(job.attemptsMade).toBe(1);
      expect(job.failedReason).toMatch(/^invalid_job:/);
      expect(renderer.render).not.toHaveBeenCalled();
      expect(sender.send).not.toHaveBeenCalled();
      expect(JSON.stringify([job, deadLetters(), lines])).not.toContain(OTP);
    });
  });

  describe('deduplicación', () => {
    it('la misma clave no crea otro job ni otro envío, ni ya completado', async () => {
      const sender = new FakeSender();
      const { enqueue, run, email } = setup(sender);
      await enqueue(welcome);
      await enqueue(welcome);
      expect(email.jobs.size).toBe(1);
      await run(idOf(welcome));
      await enqueue(welcome);
      expect(email.jobs.size).toBe(1);
      expect(email.jobs.get(idOf(welcome))!.state).toBe('completed');
      expect(sender.send).toHaveBeenCalledTimes(1);
    });

    it('el mismo UUID en dos tenants envía dos correos con claves distintas', async () => {
      const sender = new FakeSender();
      const { enqueue, run, email } = setup(sender);
      await enqueue(welcome);
      await enqueue(welcome, 'tenant-2');
      const ids = [...email.jobs.keys()];
      for (const id of ids) await run(id);
      expect(
        sender.send.mock.calls.map(([message]) => message.idempotencyKey),
      ).toEqual([
        `tenant-1/${welcome.idempotencyKey}`,
        `tenant-2/${welcome.idempotencyKey}`,
      ]);
    });

    it('otra clave sí crea otro job', async () => {
      const { enqueue, email } = setup();
      await enqueue(welcome);
      await enqueue({ ...welcome, idempotencyKey: randomUUID() });
      expect(email.jobs.size).toBe(2);
    });
  });

  describe('caducidad', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it.each([
      ['justo al vencer', TTL_MS, 'failed'],
      ['un ms antes', TTL_MS - 1, 'completed'],
    ])('%s: el job queda %3$s', async (_name, elapsed, state) => {
      const now = Date.UTC(2026, 11, 31, 12, 0, 0);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const sender = new FakeSender();
      const renderer = new FakeRenderer();
      const { enqueue, run, deadLetters } = setup(sender, renderer);
      await enqueue({ ...otpEmail, expiresAt: instant(now + TTL_MS) });
      clock.mockReturnValue(now + elapsed);
      const { job, delays } = await run(idOf(otpEmail));

      const sent = state === 'completed' ? 1 : 0;
      expect(job.state).toBe(state);
      expect(delays).toEqual([]);
      expect(renderer.render).toHaveBeenCalledTimes(sent);
      expect(sender.send).toHaveBeenCalledTimes(sent);
      expect(deadLetters()).toHaveLength(1 - sent);
      if (!sent) expect(job.failedReason).toMatch(/^expired:/);
      expect(JSON.stringify([job, deadLetters(), lines])).not.toContain(OTP);
    });

    it('si el repaso ya borró sus secretos, el motivo sigue siendo expired', async () => {
      const now = Date.UTC(2026, 11, 31, 12, 0, 0);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const { enqueue, run, email } = setup();
      await enqueue({ ...otpEmail, expiresAt: instant(now + TTL_MS) });
      clock.mockReturnValue(now + TTL_MS);
      await removeSecrets(email.jobs.get(idOf(otpEmail))!);
      const { job } = await run(idOf(otpEmail));
      expect(job.failedReason).toMatch(/^expired:/);
    });

    it('si vence entre reintentos no vuelve a enviar', async () => {
      const now = Date.UTC(2026, 11, 31, 12, 0, 0);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const sender = failing(new EmailSendError('timeout'));
      const { enqueue, attempt, email } = setup(sender);
      await enqueue({ ...otpEmail, expiresAt: instant(now + TTL_MS) });
      const job = email.jobs.get(idOf(otpEmail))!;
      await attempt(job);
      clock.mockReturnValue(now + TTL_MS);
      await expect(attempt(job)).resolves.toBeUndefined();
      expect(sender.send).toHaveBeenCalledTimes(1);
      expect(job.failedReason).toMatch(/^expired:/);
    });
  });

  describe('con las plantillas reales', () => {
    const FIRST_NAME = 'Nombre-Privado';
    const real: EmailJobRequest = {
      ...otpEmail,
      variables: { firstName: FIRST_NAME },
    };

    it.each<[string, () => FakeSender | NullEmailSender, string]>([
      ['enviado', () => new FakeSender(), 'completed'],
      [
        'rechazado por el proveedor',
        () => failing(new EmailSendError('rejected')),
        'failed',
      ],
      ['sin proveedor', () => new NullEmailSender(), 'failed'],
    ])(
      '%s: el correo generado no se guarda ni se registra',
      async (_name, create, state) => {
        const sender = create();
        const send = jest.spyOn(sender, 'send');
        const { enqueue, email, processor, attempt, deadLetters } = setup(
          sender,
          new CodeTemplateRenderer(),
        );
        await enqueue(real);
        const job = email.jobs.get(idOf(real))!;
        const process = jest.spyOn(processor, 'process');
        await attempt(job);
        expect(job.state).toBe(state);

        const [{ subject, html, text }] = send.mock.calls[0];
        expect(html).toContain(OTP);
        expect(text).toContain(FIRST_NAME);
        // Lo que BullMQ guarda como resultado del job.
        const result = process.mock.results[0].value as Promise<unknown>;
        const returned = await result.catch(() => undefined);
        const stored = JSON.stringify([job, deadLetters(), returned]);
        for (const part of [subject, 'verificar tu identidad', OTP]) {
          expect(stored).not.toContain(part);
          expect(lines.join()).not.toContain(part);
        }
        expect(lines.join()).not.toContain(FIRST_NAME);
        expect(job.failedReason ?? '').not.toContain(FIRST_NAME);
      },
    );

    it('unas variables que la plantilla no acepta fallan sin enviar ni mostrarlas', async () => {
      const sender = new FakeSender();
      const { inject, run } = setup(sender, new CodeTemplateRenderer());
      await inject({
        ...real,
        variables: { firstName: `${FIRST_NAME}\nBcc: x` },
      });
      const { job } = await run(idOf(real));
      expect(job.attemptsMade).toBe(1);
      expect(job.failedReason).toMatch(/^invalid_job:.*firstName/);
      expect(sender.send).not.toHaveBeenCalled();
      expect([...lines, ...job.stacktrace].join()).not.toContain(FIRST_NAME);
    });
  });

  describe('secretos', () => {
    const leak = () => new Error(`no se pudo usar ${OTP} para ${TO}`);

    function brokenRenderer() {
      const renderer = new FakeRenderer();
      renderer.render.mockImplementation(() => {
        throw leak();
      });
      return renderer;
    }

    it.each<[string, () => EmailSender, () => EmailTemplateRenderer, number]>([
      [
        'el proveedor falla siempre citándolo',
        () => failing(...Array.from({ length: 5 }, leak)),
        () => new FakeRenderer(),
        5,
      ],
      [
        'la plantilla falla citándolo',
        () => new FakeSender(),
        brokenRenderer,
        1,
      ],
      [
        'no hay proveedor',
        () => new NullEmailSender(),
        () => new FakeRenderer(),
        1,
      ],
    ])(
      '%s: ni logs, ni failedReason, ni stacktrace, ni DLQ, ni el job fallido',
      async (_name, sender, renderer, attempts) => {
        const { deliver, deadLetters } = setup(sender(), renderer());
        const { job } = await deliver(otpEmail);
        expect(job.state).toBe('failed');
        expect(job.attemptsMade).toBe(attempts);
        expect(deadLetters()).toHaveLength(1);

        expect(job.failedReason).not.toContain(OTP);
        expect(job.stacktrace).toHaveLength(attempts);
        expect(job.stacktrace.join()).not.toContain(OTP);
        expect(job.stacktrace.join()).not.toContain(TO);
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.join()).not.toContain(OTP);
        expect(lines.join()).not.toContain(TO);
        expect(JSON.stringify(deadLetters())).not.toContain(OTP);
        expect(JSON.stringify(job.data)).not.toContain(OTP);
      },
    );

    it('se conservan mientras quedan reintentos y se borran al completar', async () => {
      const { enqueue, attempt, email } = setup(
        failing(new EmailSendError('timeout')),
      );
      await enqueue(otpEmail);
      const job = email.jobs.get(idOf(otpEmail))!;
      await attempt(job);
      expect(JSON.stringify(job.data)).toContain(OTP);
      await attempt(job);
      expect(job.state).toBe('completed');
      expect(JSON.stringify(job.data)).not.toContain(OTP);
      expect(lines.join()).not.toContain(OTP);
    });

    it('la conciliación los borra del job y tampoco los lleva a la DLQ', async () => {
      const { enqueue, email, processor, deadLetters } = setup();
      await enqueue(otpEmail);
      // Caída entre `moveToFailed` y el evento `failed`.
      const job = email.jobs.get(idOf(otpEmail))!;
      job.state = 'failed';
      job.failedReason = 'timeout: x';
      await processor.deadLetter.reconcile(email.queue);
      expect(deadLetters()).toHaveLength(1);
      expect(JSON.stringify([deadLetters(), job.data])).not.toContain(OTP);
    });

    it.each(['error', 'duplicate'])(
      'se borran aunque la escritura en la DLQ dé %s',
      async (outcome) => {
        const { enqueue, email, dlq, processor } = setup();
        await enqueue(otpEmail);
        const job = email.jobs.get(idOf(otpEmail))!;
        job.finishedOn = Date.now();
        if (outcome === 'error') {
          dlq.queue.add.mockRejectedValueOnce(new Error('caído'));
        } else {
          await dlq.queue.add('x', {}, { jobId: `dl-${job.id}` });
        }
        await expect(
          processor.onFailed(job, new EmailSendError('timeout')),
        ).resolves.toBe(outcome);
        expect(JSON.stringify(job.data)).not.toContain(OTP);
      },
    );

    it('un replay de un correo con secretos falla sin enviar; sin ellos, envía', async () => {
      const sender = failing(
        new EmailSendError('rejected'),
        new EmailSendError('rejected'),
      );
      const { deliver, run, email, processor } = setup(sender);
      await deliver(otpEmail);
      await deliver(welcome);
      sender.send.mockClear();

      const replay = async (key: string) =>
        run(await processor.deadLetter.replay(key, email.queue));
      const withSecrets = await replay(idOf(otpEmail));
      expect(withSecrets.job.failedReason).toMatch(/^not_replayable:/);
      expect(withSecrets.job.attemptsMade).toBe(1);
      expect(sender.send).not.toHaveBeenCalled();

      const without = await replay(idOf(welcome));
      expect(without.job.state).toBe('completed');
      // El id del job cambia; la clave que recibe el proveedor, no.
      expect(sender.send.mock.calls[0][0].idempotencyKey).toBe(idOf(welcome));
    });

    it.each(['completed', 'failed'])(
      'el borrado se reintenta tras un job %s',
      async (state) => {
        const { enqueue, email, processor } = setup();
        await enqueue(otpEmail);
        const job = email.jobs.get(idOf(otpEmail))!;
        job.finishedOn = Date.now();
        const stored = jest.fn();
        // Como BullMQ: cambia `job.data` aunque Redis falle.
        const updateData = jest.fn(function (this: Job, data: unknown) {
          this.data = data;
          if (updateData.mock.calls.length < 3) {
            return Promise.reject(new Error('caído'));
          }
          stored(data);
          return Promise.resolve();
        });
        job.updateData = updateData;
        await (state === 'completed'
          ? processor.onCompleted(job, SENT)
          : processor.onFailed(job, new EmailSendError('timeout')));
        expect(stored).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(stored.mock.calls)).not.toContain(OTP);
        expect(lines.join()).not.toContain('No se pudieron borrar');
      },
    );

    it('si no se pueden borrar tras el envío, se registra y no se propaga', async () => {
      const { enqueue, email, processor } = setup();
      await enqueue(otpEmail);
      const job = email.jobs.get(idOf(otpEmail))!;
      job.updateData = () =>
        Promise.reject(new Error('redis://u:clave-sintetica@h caído'));
      await expect(processor.onCompleted(job, SENT)).resolves.toBeUndefined();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('No se pudieron borrar los datos');
      expect(lines[0]).not.toContain('clave-sintetica');
      // BullMQ emite `completed` fuera del contexto de `process`.
      expect(JSON.parse(lines[0])).toMatchObject(CONTEXT);
    });
  });

  describe('estado del mensaje (BE-07-004)', () => {
    it('los avisos de un intento con reintento pendiente llevan el contexto del job', async () => {
      const { enqueue, attempt, email, messages } = setup(
        failing(new EmailSendError('timeout')),
      );
      jest
        .spyOn(messages, 'transition')
        .mockRejectedValue(new Error('base caída'));
      await enqueue(welcome);
      await attempt(email.jobs.get(idOf(welcome))!);
      const entries = lines.map(
        (line) => JSON.parse(line) as Record<string, unknown>,
      );
      expect(entries.map(({ msg }) => msg)).toEqual([
        'Job fallido',
        'No se pudo guardar el estado de un mensaje',
      ]);
      for (const entry of entries) expect(entry).toMatchObject(CONTEXT);
    });

    it('sent con el proveedor, su id, los intentos y la fecha', async () => {
      const { deliver, messages } = setup(
        failing(new EmailSendError('timeout')),
      );
      messages.seed(welcome);
      await deliver(welcome);
      expect(messages.rows).toEqual([
        {
          tenantId: CONTEXT.tenantId,
          idempotencyKey: welcome.idempotencyKey,
          status: 'sent',
          retryable: false,
          failureReason: null,
          attempts: 2,
          provider: 'fake',
          providerMessageId: 'email-1',
          sentAt: expect.any(Date) as Date,
        },
      ]);
    });

    it('sentAt es la hora en que terminó el job, no la de la escritura (L-4)', async () => {
      const finishedOn = Date.UTC(2026, 11, 31, 11, 59, 58, 126);
      const { enqueue, email, processor, messages } = setup();
      messages.seed(welcome);
      await enqueue(welcome);
      const job = email.jobs.get(idOf(welcome))!;
      job.finishedOn = finishedOn;
      await processor.onCompleted(job, SENT);
      expect(messages.rows[0].sentAt).toEqual(new Date(finishedOn));
    });

    it('con un reintento pendiente sigue queued y cuenta el intento', async () => {
      const { enqueue, attempt, email, messages } = setup(
        failing(new EmailSendError('timeout')),
      );
      messages.seed(welcome);
      await enqueue(welcome);
      await attempt(email.jobs.get(idOf(welcome))!);
      expect(messages.rows[0]).toMatchObject({ status: 'queued', attempts: 1 });
    });

    it.each<[string, () => EmailSender, EmailJobRequest, object]>([
      [
        'agotar los intentos: reintentable',
        () =>
          failing(
            ...Array.from({ length: 5 }, () => new EmailSendError('network')),
          ),
        welcome,
        { retryable: true, failureReason: 'network', attempts: 5 },
      ],
      [
        'un error permanente: no reintentable',
        () => failing(new EmailSendError('rejected')),
        welcome,
        { retryable: false, failureReason: 'rejected', attempts: 1 },
      ],
      [
        'el adaptador nulo: provider_unavailable, no reintentable',
        () => new NullEmailSender(),
        welcome,
        {
          retryable: false,
          failureReason: 'provider_unavailable',
          attempts: 1,
        },
      ],
      [
        'un correo con secretos: no reintentable, porque ya se borraron',
        () =>
          failing(
            ...Array.from({ length: 5 }, () => new EmailSendError('network')),
          ),
        otpEmail,
        { retryable: false, failureReason: 'network', attempts: 5 },
      ],
    ])('failed tras %s', async (_name, sender, request, expected) => {
      const { deliver, messages } = setup(sender());
      messages.seed(request);
      await deliver(request);
      expect(messages.rows[0]).toMatchObject({ status: 'failed', ...expected });
      expect(JSON.stringify(messages.transition.mock.calls)).not.toContain(OTP);
      expect(JSON.stringify(messages.transition.mock.calls)).not.toContain(TO);
    });

    it('un job bloqueado que BullMQ da por fallido es reintentable', async () => {
      const { enqueue, email, processor, messages } = setup();
      messages.seed(welcome);
      await enqueue(welcome);
      const job = email.jobs.get(idOf(welcome))!;
      job.finishedOn = Date.now();
      await processor.onFailed(job, new Error('job stalled'));
      expect(messages.rows[0]).toMatchObject({
        status: 'failed',
        retryable: true,
        failureReason: 'unexpected',
      });
    });

    it('un replay que se envía pasa el mensaje de failed a sent', async () => {
      const { deliver, run, email, processor, messages } = setup(
        failing(new EmailSendError('rejected')),
      );
      messages.seed(welcome);
      await deliver(welcome);
      await run(await processor.deadLetter.replay(idOf(welcome), email.queue));
      expect(messages.rows[0]).toMatchObject({
        status: 'sent',
        failureReason: null,
      });
    });

    it('solo cambia el mensaje de su tenant', async () => {
      const { enqueue, run, messages } = setup();
      messages.seed(welcome);
      messages.seed(welcome, 'tenant-2');
      await enqueue(welcome, 'tenant-2');
      await run(`tenant-2/${welcome.idempotencyKey}`);
      expect(messages.rows.map(({ status }) => status)).toEqual([
        'queued',
        'sent',
      ]);
    });

    it('sin tenant no hay mensaje que actualizar', async () => {
      const { processor, messages } = setup();
      const job = {
        data: wrapJobData(
          { ...welcome, expiresAt: instant(Date.now() + TTL_MS) },
          { ...CONTEXT, tenantId: null },
        ),
        updateData: () => Promise.resolve(),
      };
      await processor.onCompleted(job as unknown as StoredJob, SENT);
      expect(messages.transition).not.toHaveBeenCalled();
      expect(lines).toEqual([]);
    });

    it('reintenta la escritura y, si no puede, lo registra sin reenviar', async () => {
      for (const [failures, status, logged] of [
        [2, 'sent', 0],
        [3, 'queued', 1],
      ] as const) {
        lines.length = 0;
        const sender = new FakeSender();
        const { deliver, messages } = setup(sender);
        messages.seed(welcome);
        messages.failures = failures;
        const { job } = await deliver(welcome);
        expect(job.state).toBe('completed');
        expect(sender.send).toHaveBeenCalledTimes(1);
        expect(messages.rows[0].status).toBe(status);
        expect(lines).toHaveLength(logged);
      }
      expect(lines[0]).toContain('No se pudo guardar el estado');
    });

    it('un fallo al borrar los secretos no impide guardar el estado', async () => {
      const { enqueue, email, processor, messages } = setup();
      for (const settle of [
        (job: Job) => processor.onCompleted(job, SENT),
        (job: Job) => processor.onFailed(job, new EmailSendError('timeout')),
      ]) {
        const request = { ...otpEmail, idempotencyKey: randomUUID() };
        messages.seed(request);
        await enqueue(request);
        const job = email.jobs.get(idOf(request))!;
        job.finishedOn = Date.now();
        job.updateData = () => Promise.reject(new Error('caído'));
        await settle(job);
      }
      expect(messages.rows.map(({ status }) => status)).toEqual([
        'sent',
        'failed',
      ]);
    });

    it('el adaptador de runtime no guarda nada ni cambia el envío', async () => {
      const writer = new DiscardingMessageStatusWriter();
      await expect(writer.transition()).resolves.toBeNull();
      const { dlq, enqueue, email } = setup();
      const processor = new EmailProcessor(
        dlq.queue,
        new FakeSender(),
        new FakeRenderer(),
        writer,
        RETENTION_MS,
        email.queue,
      );
      await enqueue(welcome);
      const job = email.jobs.get(idOf(welcome))!;
      await processor.onCompleted(job, await processor.process(job));
      expect(lines).toEqual([]);
    });
  });

  describe('job de un correo enviado (F-6)', () => {
    it.each([
      ['sin secretos', welcome],
      ['con secretos', otpEmail],
    ])(
      '%s: no conserva la dirección ni los nombres, y deduplica igual',
      async (_name, request) => {
        const sender = new FakeSender();
        const { deliver, enqueue, email, messages, producer } = setup(sender);
        messages.seed(request);
        const { job } = await deliver(request);
        const stored = JSON.stringify(job);
        for (const text of [TO, 'persona', 'Ana', 'Empresa', OTP]) {
          expect(stored).not.toContain(text);
        }
        expect(job.data).toEqual(
          wrapJobData(
            { idempotencyKey: request.idempotencyKey, delivered: true },
            CONTEXT,
          ),
        );
        expect(messages.rows[0].status).toBe('sent');
        await enqueue(request);
        expect(email.jobs.size).toBe(1);
        expect(sender.send).toHaveBeenCalledTimes(1);
        // Un reintento no encuentra datos con los que repetirlo.
        await expect(
          producer.find(CONTEXT.tenantId, request.idempotencyKey),
        ).resolves.toEqual({ failed: false, payload: null });
      },
    );

    it('uno fallido sí la conserva, para el reintento (caso negativo)', async () => {
      const { deliver } = setup(failing(new EmailSendError('rejected')));
      const { job } = await deliver(welcome);
      expect(JSON.stringify(job.data)).toContain(TO);
    });
  });

  describe('DLQ (BE-07-004-FIX)', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('ni la dirección ni las variables se conservan pasada la retención', async () => {
      const now = Date.UTC(2026, 11, 31, 12, 0, 0);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(now);
      const { deliver, email, dlq, processor } = setup(
        failing(new EmailSendError('rejected')),
      );
      await deliver(welcome);
      const sweep = async () => {
        await processor.deadLetter.reconcile(email.queue);
        await processor.deadLetter.purgeExpired();
        return JSON.stringify([...dlq.jobs.values(), ...email.jobs.values()]);
      };
      clock.mockReturnValue(now + RETENTION_MS - 1);
      expect(await sweep()).toContain(TO);
      expect(dlq.jobs.size).toBe(1);
      clock.mockReturnValue(now + RETENTION_MS);
      expect(await sweep()).toBe('[]');
      // La conciliación no la vuelve a crear.
      expect(await sweep()).toBe('[]');
    });

    it('el descarte del envío sustituido se repite si Redis falla (F-1)', async () => {
      const { deliver, dlq, email, messages, processor } = setup(
        failing(new EmailSendError('rejected')),
      );
      await deliver(welcome);
      const retry = { ...welcome, idempotencyKey: randomUUID() };
      messages.seed(retry);
      Object.assign(messages.rows[0], { retryOf: welcome.idempotencyKey });
      jest
        .spyOn(dlq.queue, 'getJob')
        .mockRejectedValueOnce(new Error('caído'))
        .mockRejectedValueOnce(new Error('caído'));
      await deliver(retry);
      await expect(
        processor.deadLetter.replay(idOf(welcome), email.queue),
      ).rejects.toThrow('no está en la DLQ');
    });

    it.each([
      ['se descarta', false],
      ['si no se puede, se registra y el mensaje queda sent', true],
    ])(
      'al enviar un reintento, el envío sustituido %s',
      async (_name, broken) => {
        const { deliver, dlq, email, messages } = setup(
          failing(new EmailSendError('rejected')),
        );
        await deliver(welcome);
        expect(dlq.jobs.size).toBe(1);
        const retry = { ...welcome, idempotencyKey: randomUUID() };
        messages.seed(retry);
        Object.assign(messages.rows[0], {
          status: 'failed',
          retryOf: welcome.idempotencyKey,
        });
        if (broken) {
          jest
            .spyOn(dlq.queue, 'getJob')
            .mockRejectedValue(new Error(`caído: ${TO}`));
        }
        lines.length = 0;
        await deliver(retry);
        expect(messages.rows[0].status).toBe('sent');
        expect(dlq.jobs.size).toBe(broken ? 1 : 0);
        expect(email.jobs.has(idOf(welcome))).toBe(broken);
        expect(lines).toHaveLength(broken ? 1 : 0);
        if (broken) expect(lines[0]).toContain('No se pudo descartar');
      },
    );

    it('descartado al reintentar a mano: ni replay ni conciliación lo repiten', async () => {
      const { deliver, email, dlq, processor, producer } = setup(
        failing(new EmailSendError('rejected')),
      );
      await deliver(welcome);
      await producer.discard(CONTEXT.tenantId, welcome.idempotencyKey);
      await expect(
        processor.deadLetter.replay(idOf(welcome), email.queue),
      ).rejects.toThrow('no está en la DLQ');
      await processor.deadLetter.reconcile(email.queue);
      expect(dlq.jobs.size).toBe(0);
      expect(email.jobs.size).toBe(0);
    });
  });

  it('un error del Worker se registra saneado', () => {
    setup().processor.onError(new Error('redis://u:clave-sintetica@h caído'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Error del Worker de correo');
    expect(lines[0]).not.toContain('clave-sintetica');
  });
});
