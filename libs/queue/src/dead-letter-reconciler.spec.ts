import { Logger } from '@nestjs/common';
import { DeadLetterQueue } from './dead-letter';
import { QueueDeadLetterReconciler } from './dead-letter-reconciler';

// Valores sintéticos únicamente.
const SECRET = 'clave-sintetica-rec';

function failedJob(id: string) {
  return {
    id,
    name: 'send',
    queueName: 'email',
    data: { to: 'persona@example.test' },
    attemptsMade: 5,
    opts: { attempts: 5 },
    failedReason: 'caído',
    finishedOn: Date.UTC(2026, 11, 21, 9, 0, 0),
  };
}

function fakes() {
  const stored = new Map<string, unknown>();
  const dlq = {
    name: 'email.dlq',
    add: jest.fn((_n: string, data: unknown, o: { jobId: string }) => {
      stored.set(o.jobId, data);
      return Promise.resolve({ id: o.jobId });
    }),
    getJob: jest.fn((id: string) => Promise.resolve(stored.get(id))),
    getWaiting: jest.fn(),
  };
  const source = {
    name: 'email',
    getFailedCount: jest.fn(() => Promise.resolve(2)),
    getFailed: jest.fn((start: number) =>
      Promise.resolve(start === 0 ? [failedJob('1'), failedJob('2')] : []),
    ),
  };
  return { dlq, source, stored };
}

describe('QueueDeadLetterReconciler (puerto de conciliación)', () => {
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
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

  it('concilia y registra el resumen (warn si movió algo, log si no)', async () => {
    const { dlq, source, stored } = fakes();
    const reconciler = new QueueDeadLetterReconciler(
      source as never,
      dlq as never,
    );

    expect(await reconciler.reconcile()).toEqual({
      scanned: 2,
      moved: 2,
      duplicate: 0,
      skipped: 0,
      errors: 0,
    });
    expect([...stored.keys()]).toEqual(['dl-1', 'dl-2']);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'Conciliación de la DLQ',
        queue: 'email',
        deadLetterQueue: 'email.dlq',
        moved: 2,
      }),
    );

    await reconciler.reconcile();
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ moved: 0, duplicate: 2 }),
    );
  });

  it('purga las entradas vencidas tras conciliar, y lo registra', async () => {
    const { dlq, source } = fakes();
    const clean = jest.fn().mockResolvedValue(['dl-8', 'dl-9']);
    const reconciler = new QueueDeadLetterReconciler(
      source as never,
      new DeadLetterQueue({ ...dlq, clean } as never, {
        retentionMs: Number.MAX_SAFE_INTEGER,
      }),
    );
    await reconciler.reconcile();
    expect(clean).toHaveBeenCalledWith(Number.MAX_SAFE_INTEGER, 0, 'wait');
    expect(clean.mock.invocationCallOrder[0]).toBeGreaterThan(
      dlq.add.mock.invocationCallOrder[1],
    );
    expect(log).toHaveBeenCalledWith({
      msg: 'Entradas vencidas quitadas de la DLQ',
      queue: 'email',
      deadLetterQueue: 'email.dlq',
      purged: 2,
    });
  });

  it('llamadas solapadas comparten el mismo barrido', async () => {
    const { dlq, source } = fakes();
    const reconciler = new QueueDeadLetterReconciler(
      source as never,
      new DeadLetterQueue(dlq as never),
    );
    const [a, b] = await Promise.all([
      reconciler.reconcile(),
      reconciler.reconcile(),
    ]);
    expect(a).toBe(b);
    expect(dlq.add).toHaveBeenCalledTimes(2);
    // Terminado el barrido, uno nuevo vuelve a leer la cola.
    await reconciler.reconcile();
    expect(source.getFailed).toHaveBeenCalledTimes(2);
  });

  describe('con cursor: recientes más un tramo de antiguos', () => {
    function withCursor(initial: number | null) {
      const { dlq, source, stored } = fakes();
      // De más a menos reciente: '9' ... '1'.
      const jobs = [9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => ({
        ...failedJob(String(n)),
        finishedOn: n,
      }));
      source.getFailedCount.mockImplementation(() => Promise.resolve(9));
      source.getFailed.mockImplementation(((start: number, end: number) =>
        Promise.resolve(jobs.slice(start, end + 1))) as never);
      let cursor = initial;
      const cursors = {
        load: jest.fn(() => Promise.resolve(cursor)),
        save: jest.fn((_queue: string, next: number | null) => {
          cursor = next;
          return Promise.resolve();
        }),
      };
      const reconciler = new QueueDeadLetterReconciler(
        source as never,
        dlq as never,
        cursors,
      );
      return { reconciler, cursors, source, stored };
    }
    const limits = { pageSize: 3, maxJobs: 3 };

    it('suma ambos informes y guarda el avance', async () => {
      const { reconciler, cursors, stored } = withCursor(null);
      expect(await reconciler.reconcile(limits)).toMatchObject({
        scanned: 6,
        moved: 6,
      });
      expect(cursors.save).toHaveBeenLastCalledWith('email', 4);
      await reconciler.reconcile(limits);
      expect(cursors.save).toHaveBeenLastCalledWith('email', null);
      expect(stored.size).toBe(9);
    });

    it('si el tramo falla no avanza el cursor (caso negativo)', async () => {
      const { reconciler, cursors, source, stored } = withCursor(7);
      const read = source.getFailed.getMockImplementation()!;
      source.getFailed.mockImplementation((start) =>
        start >= 3 ? Promise.reject(new Error('caído')) : read(start),
      );
      await expect(reconciler.reconcile(limits)).rejects.toThrow('caído');
      expect(cursors.save).not.toHaveBeenCalled();
      source.getFailed.mockImplementation(read);
      await reconciler.reconcile(limits);
      expect(stored.has('dl-6')).toBe(true);
    });
  });

  it('error al leer failed: registra saneado y rechaza (caso negativo)', async () => {
    const { dlq, source } = fakes();
    source.getFailed.mockRejectedValueOnce(
      new Error(`connect redis://usuario-sint:${SECRET}@redis.example.test`),
    );
    const reconciler = new QueueDeadLetterReconciler(
      source as never,
      dlq as never,
    );
    await expect(reconciler.reconcile()).rejects.toThrow('connect');
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        msg: 'No se pudo conciliar la DLQ',
        failedReason: 'connect redis://***@redis.example.test',
      }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
    // Se puede volver a intentar.
    await expect(reconciler.reconcile()).resolves.toMatchObject({ moved: 2 });
  });
});
