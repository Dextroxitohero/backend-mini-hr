import { getQueueToken } from '@nestjs/bullmq';
import { Logger, Scope } from '@nestjs/common';
import type { Provider } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RequestContext } from '@app/common';
import type { DeadLetterQueue } from './dead-letter';
import { DeadLetterProcessor } from './dead-letter-processor';
import {
  DEAD_LETTER_RECONCILE_QUEUE,
  DEFAULT_RECONCILE_INTERVAL_MS,
  DeadLetterReconcileModule,
  DeadLetterReconcileScheduler,
  resolveReconcileSchedule,
} from './dead-letter-scheduler';

// Sin Redis: Queue y Worker de BullMQ sustituidos por dobles que registran
// el orden de las llamadas. Todos los valores son sintéticos.
const SECRET = 'clave-sintetica-plan';
const REDIS_ERROR = `connect redis://usuario-sint:${SECRET}@redis.example.test`;

type Listener = (error: Error) => void;
type Sweep = (job: { id: string; data: unknown }) => Promise<void>;

/** Fallo del siguiente `setGlobalConcurrency` (se consume una vez). */
let mockConcurrencyError: Error | undefined;
/** Hashes de Redis: `clave|campo` → valor. */
const mockHashes = new Map<string, string>();
const mockRedis = {
  hget: (key: string, field: string) =>
    Promise.resolve(mockHashes.get(`${key}|${field}`) ?? null),
  hset: (key: string, data: Record<string, number>) => {
    for (const [field, value] of Object.entries(data)) {
      mockHashes.set(`${key}|${field}`, String(value));
    }
    return Promise.resolve(1);
  },
  hdel: (key: string, field: string) =>
    Promise.resolve(Number(mockHashes.delete(`${key}|${field}`))),
};
const mockCalls: string[] = [];
const mockQueues: MockQueue[] = [];
const mockWorkers: MockWorker[] = [];

class MockQueue {
  readonly listeners = new Map<string, Listener>();
  readonly setGlobalConcurrency = jest.fn((n: number) => {
    const failure = mockConcurrencyError;
    mockConcurrencyError = undefined;
    if (failure) return Promise.reject(failure);
    mockCalls.push(`concurrency:${n}`);
    return Promise.resolve();
  });
  readonly upsertJobScheduler = jest.fn((id: string, ...rest: unknown[]) => {
    void rest;
    mockCalls.push(`upsert:${id}`);
    return Promise.resolve();
  });
  readonly toKey = (type: string) => `mini-hr:${this.name}:${type}`;
  readonly getBackend = () => ({ client: Promise.resolve(mockRedis) });
  readonly close = jest.fn(() => {
    mockCalls.push('queue.close');
    return Promise.resolve();
  });
  constructor(
    readonly name: string,
    readonly opts: unknown,
  ) {
    mockQueues.push(this);
  }
  on(event: string, listener: Listener) {
    this.listeners.set(event, listener);
  }
}

class MockWorker {
  readonly listeners = new Map<string, Listener>();
  readonly close = jest.fn(() => {
    mockCalls.push('worker.close');
    return Promise.resolve();
  });
  constructor(
    readonly name: string,
    readonly sweep: Sweep,
    readonly opts: unknown,
  ) {
    mockCalls.push('worker');
    mockWorkers.push(this);
  }
  on(event: string, listener: Listener) {
    this.listeners.set(event, listener);
  }
}

jest.mock('bullmq', () => ({
  ...jest.requireActual<object>('bullmq'),
  Queue: function (name: string, opts: unknown) {
    return new MockQueue(name, opts);
  },
  Worker: function (name: string, sweep: Sweep, opts: unknown) {
    return new MockWorker(name, sweep, opts);
  },
}));

class EmailProcessor extends DeadLetterProcessor {
  protected handle(): Promise<void> {
    return Promise.resolve();
  }
}
class ReportsProcessor extends EmailProcessor {}

const connection = { host: 'redis.example.test' };

function fakeQueues(name: string) {
  const stored = new Map<string, unknown>();
  const failed = {
    id: '1',
    name: 'send',
    queueName: name,
    data: {},
    attemptsMade: 5,
    opts: { attempts: 5 },
    failedReason: 'caído',
  };
  return {
    stored,
    source: {
      name,
      opts: { connection, prefix: 'mini-hr', defaultJobOptions: {} },
      getFailed: jest.fn(() => Promise.resolve([failed])),
      getFailedCount: jest.fn(() => Promise.resolve(1)),
    },
    dlq: {
      name: `${name}.dlq`,
      add: jest.fn((_n: string, data: unknown, o: { jobId: string }) => {
        stored.set(o.jobId, data);
        return Promise.resolve({ id: o.jobId });
      }),
      getJob: jest.fn((id: string) => Promise.resolve(stored.get(id))),
      getWaiting: jest.fn(),
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('DeadLetterReconcileScheduler', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;
  let closeApp: (() => Promise<void>) | undefined;

  beforeEach(() => {
    mockCalls.length = mockQueues.length = mockWorkers.length = 0;
    mockHashes.clear();
    closeApp = undefined;
    const spy = (level: 'log' | 'warn' | 'error') =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    spy('log');
    warn = spy('warn');
    error = spy('error');
  });

  afterEach(async () => {
    await closeApp?.();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  async function start(
    providers: Provider[],
    options?: Parameters<typeof DeadLetterReconcileModule.register>[0],
  ) {
    const moduleRef = await Test.createTestingModule({
      imports: [DeadLetterReconcileModule.register(options)],
      providers,
    }).compile();
    await moduleRef.init();
    closeApp = () => moduleRef.close();
    await flush();
    return moduleRef.get(DeadLetterReconcileScheduler);
  }

  const emailProviders = (email = fakeQueues('email')): Provider[] => [
    { provide: getQueueToken('email'), useValue: email.source },
    {
      provide: EmailProcessor,
      useFactory: () => new EmailProcessor(email.dlq as never),
    },
  ];

  it('un scheduler por cola, con el límite global antes de Worker y schedulers', async () => {
    const reports = fakeQueues('reports');
    const scheduler = await start(
      [
        ...emailProviders(),
        { provide: getQueueToken('reports'), useValue: reports.source },
        {
          provide: ReportsProcessor,
          useFactory: () => new ReportsProcessor(reports.dlq as never),
        },
        // Segundo processor de la misma cola: no crea otro scheduler.
        {
          provide: 'otro-reports',
          useFactory: () => new ReportsProcessor(reports.dlq as never),
        },
      ],
      { intervalMs: 60_000 },
    );

    expect(scheduler.queueNames).toEqual(['email', 'reports']);
    expect(mockCalls).toEqual([
      'concurrency:1',
      'upsert:email',
      'upsert:reports',
      'worker',
    ]);
    expect(mockQueues[0]).toMatchObject({
      name: DEAD_LETTER_RECONCILE_QUEUE,
      opts: { connection, prefix: 'mini-hr' },
    });
    expect(mockQueues[0].upsertJobScheduler).toHaveBeenCalledWith(
      'email',
      { every: 60_000 },
      expect.objectContaining({ data: { queue: 'email' } }),
    );
    expect(mockWorkers[0]).toMatchObject({
      name: DEAD_LETTER_RECONCILE_QUEUE,
      opts: { connection, prefix: 'mini-hr', concurrency: 1 },
    });
  });

  it('el barrido concilia la cola con los límites y un requestId propio', async () => {
    const email = fakeQueues('email');
    let requestId: string | undefined;
    email.source.getFailed.mockImplementationOnce(() => {
      requestId = RequestContext.current()?.requestId;
      return Promise.resolve([]);
    });
    await start(emailProviders(email), { pageSize: 10, maxJobs: 20 });
    const { sweep } = mockWorkers[0];

    await sweep({ id: 'r1', data: { queue: 'email' } });
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(email.source.getFailed).toHaveBeenCalledWith(0, 9);

    const seen: (string | undefined)[] = [requestId];
    email.source.getFailedCount.mockImplementation(() => {
      seen.push(RequestContext.requestId());
      return Promise.resolve(1);
    });
    await sweep({ id: 'r1', data: { queue: 'email' } });
    const [first, repeated] = seen;
    expect(repeated).toBe(first);
    seen.length = 0;
    await sweep({ id: 'r2', data: { queue: 'email' } });
    expect(seen[0]).not.toBe(first);
    await sweep({ id: 'r3', data: { queue: 'email' } });
    expect([...email.stored.keys()]).toEqual(['dl-1']);
    expect(email.dlq.add).toHaveBeenCalledTimes(1);
  });

  it('los failed antiguos avanzan con un cursor en Redis que sobrevive al reinicio', async () => {
    const email = fakeQueues('email');
    // De más a menos reciente: '7' ... '1'.
    const jobs = [7, 6, 5, 4, 3, 2, 1].map((n) => ({
      id: String(n),
      name: 'send',
      queueName: 'email',
      data: {},
      attemptsMade: 5,
      opts: { attempts: 5 },
      failedReason: 'caído',
      finishedOn: n,
    }));
    email.source.getFailedCount.mockImplementation(() => Promise.resolve(7));
    email.source.getFailed.mockImplementation(((start: number, end: number) =>
      Promise.resolve(jobs.slice(start, end + 1))) as never);
    const field = `mini-hr:${DEAD_LETTER_RECONCILE_QUEUE}:cursors|email`;
    const options = { pageSize: 2, maxJobs: 2 };
    const job = { id: 'r', data: { queue: 'email' } };

    await start(emailProviders(email), options);
    await mockWorkers[0].sweep(job);
    expect(mockHashes.get(field)).toBe('4');
    await closeApp!();

    // Otro proceso (o el mismo tras reiniciar) sigue donde acabó.
    await start(emailProviders(email), options);
    await mockWorkers[1].sweep(job);
    expect(mockHashes.get(field)).toBe('2');
    await mockWorkers[1].sweep(job);
    expect(mockHashes.has(field)).toBe(false);
    expect(email.stored.size).toBe(7);

    // Valor ilegible: empieza otra vuelta (caso negativo).
    mockHashes.set(field, 'no-es-un-cursor');
    await mockWorkers[1].sweep(job);
    expect(mockHashes.get(field)).toBe('4');
  });

  it('dos barridos simultáneos de la misma cola comparten uno', async () => {
    const email = fakeQueues('email');
    await start(emailProviders(email));
    const { sweep } = mockWorkers[0];
    await Promise.all([
      sweep({ id: 'r1', data: { queue: 'email' } }),
      sweep({ id: 'r2', data: { queue: 'email' } }),
    ]);
    expect(email.source.getFailed).toHaveBeenCalledTimes(1);
  });

  it('sin DeadLetterProcessor no abre conexión (caso negativo)', async () => {
    const scheduler = await start([{ provide: 'otro', useValue: {} }]);
    expect(scheduler.queueNames).toEqual([]);
    expect(mockQueues).toHaveLength(0);
    expect(mockWorkers).toHaveLength(0);
  });

  it.each([
    ['cola desconocida', { queue: 'retirada' }],
    ['datos inválidos', undefined],
  ])('barrido con %s: warn y se omite (caso negativo)', async (_c, data) => {
    const email = fakeQueues('email');
    await start(emailProviders(email));
    await mockWorkers[0].sweep({ id: 'r1', data });
    expect(email.source.getFailed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'r1' }));
  });

  it('error de lectura: el barrido falla sin credenciales (caso negativo)', async () => {
    const email = fakeQueues('email');
    email.source.getFailed.mockRejectedValueOnce(new Error(REDIS_ERROR));
    await start(emailProviders(email));
    const failure = await mockWorkers[0]
      .sweep({ id: 'r1', data: { queue: 'email' } })
      .catch((e: unknown) => e as Error);
    expect(failure).toBeInstanceOf(Error);
    const { message, stack } = failure as Error;
    expect(message).toBe('connect redis://***@redis.example.test');
    expect(stack).not.toContain(SECRET);
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
  });

  it('si falla la planificación no crea el Worker y la reintenta', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    const email = fakeQueues('email');
    mockConcurrencyError = new Error(REDIS_ERROR);
    await start(emailProviders(email));

    expect(mockWorkers).toHaveLength(0);
    expect(mockCalls).toEqual([]);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        queues: ['email'],
        failedReason: 'connect redis://***@redis.example.test',
      }),
    );

    jest.advanceTimersByTime(30_000);
    await flush();
    expect(mockCalls).toEqual(['concurrency:1', 'upsert:email', 'worker']);
  });

  it('errores de conexión de Queue y Worker se registran saneados', async () => {
    await start(emailProviders());
    mockQueues[0].listeners.get('error')!(new Error(REDIS_ERROR));
    mockWorkers[0].listeners.get('error')!(new Error(REDIS_ERROR));
    expect(error).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
  });

  it('al apagar cierra primero el Worker (barrido en curso) y luego la cola', async () => {
    await start(emailProviders());
    mockCalls.length = 0;
    await closeApp!();
    closeApp = undefined;
    expect(mockCalls).toEqual(['worker.close', 'queue.close']);
  });

  it('processor cuya cola no está registrada → no arranca (caso negativo)', async () => {
    const [, processor] = emailProviders();
    await expect(start([processor])).rejects.toThrow(
      'La cola "email" no está registrada',
    );
    expect(mockQueues).toHaveLength(0);
  });

  it('DLQ inyectada que no es <cola>.dlq → no arranca (caso negativo)', async () => {
    await expect(
      start([
        {
          provide: EmailProcessor,
          useFactory: () => new EmailProcessor({ name: 'email' } as never),
        },
      ]),
    ).rejects.toThrow('no es <cola>.dlq');
  });

  it('processor con scope de request: warn y sin conciliación', async () => {
    const scoped = {
      provide: EmailProcessor,
      scope: Scope.REQUEST,
      useClass: EmailProcessor,
    };
    Reflect.defineMetadata('design:paramtypes', ['dlq'], EmailProcessor);
    const scheduler = await start([
      { provide: 'dlq', useValue: fakeQueues('email').dlq },
      scoped,
    ]);
    Reflect.deleteMetadata('design:paramtypes', EmailProcessor);
    expect(scheduler.queueNames).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ processor: 'EmailProcessor' }),
    );
  });

  it('comparte la DeadLetterQueue del processor', () => {
    const processor = new EmailProcessor(fakeQueues('email').dlq as never);
    const shared: DeadLetterQueue = processor.deadLetter;
    expect(shared.name).toBe('email.dlq');
  });
});

describe('resolveReconcileSchedule', () => {
  it('valores por defecto', () => {
    expect(resolveReconcileSchedule()).toEqual({
      intervalMs: DEFAULT_RECONCILE_INTERVAL_MS,
      pageSize: 100,
      maxJobs: 1_000,
    });
  });

  it.each([
    { intervalMs: 9_999 },
    { intervalMs: Number.NaN },
    { pageSize: 0 },
    { maxJobs: 10_001 },
    { maxJobs: 1.5 },
  ])('fuera de rango → rechaza (caso negativo): %j', (options) => {
    expect(() => DeadLetterReconcileModule.register(options)).toThrow(
      'debe ser un entero entre',
    );
  });
});
