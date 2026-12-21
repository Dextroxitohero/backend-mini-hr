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
