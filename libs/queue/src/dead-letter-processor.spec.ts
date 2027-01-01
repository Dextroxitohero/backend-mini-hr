import { Logger } from '@nestjs/common';
import { OnWorkerEvent } from '@nestjs/bullmq';
import { RequestContext } from '@app/common';
import { UnrecoverableError } from 'bullmq';
import type { Job } from 'bullmq';
import {
  DeadLetterProcessor,
  InjectDeadLetterQueue,
} from './dead-letter-processor';
import { DeadLetterQueue } from './dead-letter';
import type { DeadLetterPayload } from './dead-letter';
import { wrapJobData } from './job-context';

// Valores sintéticos únicamente.
const SECRET = 'clave-sintetica-789';
const NOW = new Date(Date.UTC(2026, 11, 21, 9, 0, 0));

/** DLQ en memoria: `add` asíncrono y deduplicado por `jobId` como BullMQ. */
class FakeDlq {
  readonly jobs = new Map<string, { id: string; data: unknown }>();
  readonly add = jest.fn(
    async (_name: string, data: unknown, opts: { jobId: string }) => {
      await new Promise((r) => setImmediate(r));
      if (!this.jobs.has(opts.jobId)) {
        this.jobs.set(opts.jobId, { id: opts.jobId, data });
      }
      return this.jobs.get(opts.jobId);
    },
  );
  readonly getJob = jest.fn(async (id: string) => {
    await new Promise((r) => setImmediate(r));
    return this.jobs.get(id);
  });
  readonly getWaiting = jest.fn();
  constructor(readonly name = 'email.dlq') {}
}

class EmailProcessor extends DeadLetterProcessor<{ fail?: boolean }, string> {
  protected handle(payload: { fail?: boolean }): Promise<string> {
    if (payload.fail) {
      return Promise.reject(
        new Error(`smtp://buzon-sint:${SECRET}@smtp.example.test rechazó`),
      );
    }
    return Promise.resolve('ok');
  }

  protected override now(): Date {
    return NOW;
  }
}

const FINISHED_ON = Date.UTC(2026, 11, 21, 8, 59, 0);

/**
 * Job tal como llega al evento `failed`: BullMQ fija `finishedOn` en
 * `moveToFailed` solo si no lo reintenta. Por defecto se simula la política
 * estándar (definitivo al agotar los 3 intentos); `finished` permite simular
 * las otras decisiones de BullMQ (backoff -1, `maxStartedAttempts`).
 */
function job(
  attemptsMade: number,
  requestId = 'req-sint-1',
  finished = attemptsMade >= 3,
): Job {
  return {
    id: '7',
    name: 'send',
    queueName: 'email',
    data: wrapJobData({ fail: true }, { requestId, tenantId: null }),
    attemptsMade,
    opts: { attempts: 3 },
    ...(finished ? { finishedOn: FINISHED_ON } : {}),
  } as unknown as Job;
}

const failure = () =>
  new Error(`smtp://buzon-sint:${SECRET}@smtp.example.test rechazó`);

describe('DeadLetterProcessor', () => {
  let dlq: FakeDlq;
  let processor: EmailProcessor;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    dlq = new FakeDlq();
    processor = new EmailProcessor(dlq as never);
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    log = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('registra onFailed como listener del evento "failed" (heredable)', () => {
    // Referencia: un método decorado igual, sin depender de constantes internas.
    class Reference {
      @OnWorkerEvent('failed')
      handler(): void {}
    }
    const reference = Object.getOwnPropertyDescriptor(
      Reference.prototype,
      'handler',
    )!.value as object;
    const onFailed = Object.getOwnPropertyDescriptor(
      DeadLetterProcessor.prototype,
      'onFailed',
    )!.value as object;
    const keys = Reflect.getMetadataKeys(reference) as unknown[];
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(Reflect.getMetadata(key, onFailed)).toEqual(
        Reflect.getMetadata(key, reference),
      );
    }
    // Las subclases heredan el mismo método decorado.
    expect(Object.hasOwn(EmailProcessor.prototype, 'onFailed')).toBe(false);
  });

  it('acepta una DeadLetterQueue ya construida', () => {
    const shared = new DeadLetterQueue(dlq as never);
    expect(
      (new EmailProcessor(shared) as unknown as { deadLetter: unknown })
        .deadLetter,
    ).toBe(shared);
  });

  it('InjectDeadLetterQueue apunta a <cola>.dlq', () => {
    expect(typeof InjectDeadLetterQueue('email')).toBe('function');
    expect(() => InjectDeadLetterQueue('Email Inválida')).toThrow();
  });

  it('intento intermedio: no mueve a DLQ ni registra', async () => {
    await expect(processor.onFailed(job(1), failure())).resolves.toBe(
      'not-final',
    );
    expect(dlq.add).not.toHaveBeenCalled();
    expect(dlq.getJob).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('último intento: mueve a DLQ con requestId, cola, intento y motivo saneado', async () => {
    let ctxAtLog: string | undefined;
    warn.mockImplementation(() => {
      ctxAtLog = RequestContext.requestId();
    });
    await expect(processor.onFailed(job(3), failure())).resolves.toBe('moved');

    expect(dlq.add).toHaveBeenCalledTimes(1);
    const [name, payload, opts] = dlq.add.mock.calls[0] as [
      string,
      DeadLetterPayload,
      { jobId: string; attempts: number },
    ];
    expect(name).toBe('send');
    expect(opts).toMatchObject({ jobId: 'dl-7', attempts: 1 });
    expect(payload).toEqual({
      originalQueue: 'email',
      originalJobId: '7',
      name: 'send',
      data: job(3).data as unknown,
      requestId: 'req-sint-1',
      tenantId: null,
      attemptsMade: 3,
      maxAttempts: 3,
      errorName: 'Error',
      failedReason: 'smtp://***@smtp.example.test rechazó',
      failedAt: '2026-12-21T09:00:00.000Z',
    });

    expect(ctxAtLog).toBe('req-sint-1');
    expect(warn).toHaveBeenCalledWith({
      msg: 'Job movido a la DLQ',
      queue: 'email',
      jobId: '7',
      jobName: 'send',
      attemptsMade: 3,
      maxAttempts: 3,
      deadLetterQueue: 'email.dlq',
      errorName: 'Error',
      failedReason: 'smtp://***@smtp.example.test rechazó',
    });
    expect(
      JSON.stringify([payload, warn.mock.calls, error.mock.calls]),
    ).not.toContain(SECRET);
  });

  it('UnrecoverableError en el primer intento → DLQ', async () => {
    await expect(
      processor.onFailed(job(1), new UnrecoverableError('payload inválido')),
    ).resolves.toBe('moved');
    expect(dlq.jobs.size).toBe(1);
  });

  it('BullMQ falla sin agotar intentos (backoff -1 / maxStartedAttempts) → DLQ', async () => {
    await expect(
      processor.onFailed(job(1, 'req-sint-1', true), failure()),
    ).resolves.toBe('moved');
    expect(dlq.jobs.size).toBe(1);
  });

  it('no recalcula: intentos "agotados" sin finishedOn → not-final (caso negativo)', async () => {
    await expect(
      processor.onFailed(job(3, 'req-sint-1', false), failure()),
    ).resolves.toBe('not-final');
    expect(dlq.add).not.toHaveBeenCalled();
  });

  it('notificaciones repetidas: una sola entrada, la segunda es duplicate', async () => {
    expect(await processor.onFailed(job(3), failure())).toBe('moved');
    expect(await processor.onFailed(job(3), failure())).toBe('duplicate');
    expect(dlq.add).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'Job ya presente en la DLQ; notificación repetida ignorada',
      }),
    );
  });

  it('notificaciones concurrentes: un solo add y requestId correcto en cada log', async () => {
    const seen: (string | undefined)[] = [];
    log.mockImplementation(() => seen.push(RequestContext.requestId()));
    warn.mockImplementation(() => seen.push(RequestContext.requestId()));
    const outcomes = await Promise.all([
      processor.onFailed(job(3), failure()),
      processor.onFailed(job(3), failure()),
      processor.onFailed(job(3), failure()),
    ]);
    expect([...outcomes].sort()).toEqual(['duplicate', 'duplicate', 'moved']);
    expect(dlq.add).toHaveBeenCalledTimes(1);
    expect(dlq.jobs.size).toBe(1);
    expect(seen).toEqual(['req-sint-1', 'req-sint-1', 'req-sint-1']);
    expect(RequestContext.current()).toBeUndefined();
  });

  it('jobs distintos concurrentes no mezclan contexto (ALS)', async () => {
    const byJob = new Map<string, string | undefined>();
    warn.mockImplementation((entry: { jobId: string }) =>
      byJob.set(entry.jobId, RequestContext.requestId()),
    );
    const a = { ...job(3, 'req-sint-a'), id: 'a' } as Job;
    const b = { ...job(3, 'req-sint-b'), id: 'b' } as Job;
    await Promise.all([
      processor.onFailed(a, failure()),
      processor.onFailed(b, failure()),
    ]);
    expect(byJob).toEqual(
      new Map([
        ['a', 'req-sint-a'],
        ['b', 'req-sint-b'],
      ]),
    );
    expect(dlq.jobs.size).toBe(2);
  });

  it('job ausente en el evento → ignored', async () => {
    await expect(processor.onFailed(undefined, failure())).resolves.toBe(
      'ignored',
    );
  });

  it('fallo al escribir en la DLQ: no rechaza y registra el error saneado', async () => {
    dlq.add.mockRejectedValueOnce(
      new Error(`connect redis://usuario-sint:${SECRET}@redis.example.test`),
    );
    await expect(processor.onFailed(job(3), failure())).resolves.toBe('error');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'No se pudo mover el job a la DLQ',
        jobId: '7',
        dlqFailedReason: 'connect redis://***@redis.example.test',
      }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
    // Un reintento posterior de la notificación sí lo mueve.
    await expect(processor.onFailed(job(3), failure())).resolves.toBe('moved');
  });

  it('DLQ de otra cola: no escribe y lo registra (caso negativo)', async () => {
    const wrong = new EmailProcessor(new FakeDlq('reports.dlq') as never);
    await expect(wrong.onFailed(job(3), failure())).resolves.toBe('error');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        dlqFailedReason: 'La DLQ no corresponde a la cola del job',
      }),
    );
  });

  it('process sigue registrando el fallo saneado y relanzando', async () => {
    await expect(processor.process(job(1))).rejects.toThrow('rechazó');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'Job fallido',
        failedReason: 'smtp://***@smtp.example.test rechazó',
      }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
  });
});

describe('DeadLetterProcessor (reloj por defecto)', () => {
  class PlainProcessor extends DeadLetterProcessor {
    protected handle(): Promise<unknown> {
      return Promise.resolve(undefined);
    }
  }

  afterEach(() => jest.restoreAllMocks());

  it('usa la hora actual en UTC para failedAt', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const dlq = new FakeDlq();
    await new PlainProcessor(dlq as never).onFailed(job(3), failure());
    const payload = dlq.add.mock.calls[0][1] as DeadLetterPayload;
    expect(payload.failedAt).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
    );
  });
});

describe('DeadLetterProcessor: onFailed no se redefine (BE-01-FIX-03)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rechaza una subclase que redefine onFailed (perdería el listener)', () => {
    class Overriding extends DeadLetterProcessor {
      protected handle(): Promise<unknown> {
        return Promise.resolve(undefined);
      }
      override onFailed(): Promise<'ignored'> {
        return Promise.resolve('ignored');
      }
    }
    expect(() => new Overriding(new FakeDlq() as never)).toThrow(
      'redefine onFailed',
    );
  });

  it('afterFailed recibe cada resultado; si falla se registra saneado', async () => {
    const seen: string[] = [];
    class Hooked extends DeadLetterProcessor {
      protected handle(): Promise<unknown> {
        return Promise.resolve(undefined);
      }
      protected override afterFailed(outcome: string): void {
        seen.push(`${outcome}:${RequestContext.requestId() ?? '-'}`);
        if (outcome === 'duplicate') {
          throw new Error(`hook token=${SECRET}`);
        }
      }
    }
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const hooked = new Hooked(new FakeDlq() as never);

    expect(await hooked.onFailed(job(1), failure())).toBe('not-final');
    expect(await hooked.onFailed(job(3), failure())).toBe('moved');
    expect(await hooked.onFailed(job(3), failure())).toBe('duplicate');
    expect(seen).toEqual([
      'not-final:req-sint-1',
      'moved:req-sint-1',
      'duplicate:req-sint-1',
    ]);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'Error en afterFailed',
        failedReason: `hook token=***`,
      }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
  });

  it.each([
    ['not-final', 1],
    ['moved', 3],
  ])(
    '%s dentro de otro contexto: afterFailed usa el del job, sin alterar el ajeno',
    async (outcome, attemptsMade) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const seen: unknown[] = [];
      class Hooked extends DeadLetterProcessor {
        protected handle(): Promise<unknown> {
          return Promise.resolve(undefined);
        }
        protected override async afterFailed(): Promise<void> {
          seen.push(RequestContext.current());
          await new Promise((r) => setImmediate(r));
          seen.push(RequestContext.current());
        }
      }
      const hooked = new Hooked(new FakeDlq() as never);
      const failed = job(attemptsMade);
      failed.data = wrapJobData(
        {},
        { requestId: 'req-job', tenantId: 'tenant-job' },
      );
      const foreign = { requestId: 'req-ajeno', tenantId: 'tenant-ajeno' };
      await RequestContext.run(foreign, async () => {
        expect(await hooked.onFailed(failed, failure())).toBe(outcome);
        expect(RequestContext.current()).toBe(foreign);
      });
      const own = { requestId: 'req-job', tenantId: 'tenant-job' };
      expect(seen).toEqual([own, own]);
    },
  );
});
