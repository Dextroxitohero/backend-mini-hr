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
  RenderedEmail,
} from '@app/notifications';
import type { DeadLetterPayload } from '@app/queue';
import { EmailProcessor } from './email.processor';
import { removeSecrets } from './remove-secrets';

const OTP = randomBytes(8).toString('hex');
const TO = 'persona.privada@example.invalid';
const TTL_MS = 900_000;
const CONTEXT = { requestId: 'req-correo-1', tenantId: 'tenant-1' };
const welcome: EmailJobRequest = {
  idempotencyKey: randomUUID(),
  to: TO,
  template: 'welcome',
  templateVersion: 2,
  variables: { firstName: 'Ana' },
};
const otpEmail: EmailJobRequest = {
  ...welcome,
  idempotencyKey: randomUUID(),
  template: 'otp',
  secrets: { otp: OTP },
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
  };
  return { jobs, queue: queue as typeof queue & Queue };
}

class FakeSender extends EmailSender {
  readonly send = jest.fn<Promise<EmailSendResult>, [EmailMessage]>(() =>
    Promise.resolve(SENT),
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
    const processor = new EmailProcessor(dlq.queue, sender, renderer);
    const producer = new EmailQueueProducer(email.queue, {
      ttlMs: TTL_MS,
    });
    const enqueue = (request: EmailJobRequest, tenantId = CONTEXT.tenantId) =>
      RequestContext.run({ ...CONTEXT, tenantId }, () =>
        producer.enqueue(request),
      );

    /** Un intento, con lo que BullMQ guarda y los eventos que emite. */
    async function attempt(job: StoredJob): Promise<number | undefined> {
      const failure = await processor.process(job).then(
        () => undefined,
        (error: unknown) => error as Error,
      );
      if (!failure) {
        job.attemptsMade += 1;
        job.state = 'completed';
        await processor.onCompleted(job);
        return undefined;
      }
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
      processor,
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
        templateVersion: 2,
        variables: { firstName: 'Ana' },
        secrets: { otp: OTP },
      });
      expect(sender.send).toHaveBeenCalledWith({
        to: TO,
        subject: 'otp v2',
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
      const { deliver } = setup(sender, new CodeTemplateRenderer());
      const { job } = await deliver(welcome);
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
      await enqueue(otpEmail);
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
      await enqueue(otpEmail);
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
      await enqueue(otpEmail);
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
      templateVersion: 1,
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
      const { deliver } = setup(sender, new CodeTemplateRenderer());
      const { job } = await deliver({
        ...real,
        variables: { firstName: `${FIRST_NAME}\nBcc: x` },
      });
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
          ? processor.onCompleted(job)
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
      await expect(processor.onCompleted(job)).resolves.toBeUndefined();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('No se pudieron borrar los secretos');
      expect(lines[0]).not.toContain('clave-sintetica');
    });
  });

  it('un error del Worker se registra saneado', () => {
    setup().processor.onError(new Error('redis://u:clave-sintetica@h caído'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Error del Worker de correo');
    expect(lines[0]).not.toContain('clave-sintetica');
  });
});
