import { Processor } from '@nestjs/bullmq';
import { Logger, Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  DEAD_LETTER_RECONCILE_QUEUE,
  DeadLetterProcessor,
  DeadLetterReconcileScheduler,
  InjectDeadLetterQueue,
  QueueModule,
} from '@app/queue';
import type { Queue } from 'bullmq';
import { WorkerModule } from './worker.module';

/**
 * Cableado del Worker sin Redis (BE-01-FIX-04): basta con registrar una cola y
 * su `DeadLetterProcessor` para que se concilie periódicamente. `Queue` y
 * `Worker` de BullMQ son dobles; URL sintética.
 */
const mockUpsert = jest.fn().mockResolvedValue(undefined);
const mockWorkerNames: string[] = [];

jest.mock('bullmq', () => {
  class Base {
    on = jest.fn();
    close = jest.fn().mockResolvedValue(undefined);
    constructor(
      readonly name: string,
      readonly opts: unknown,
    ) {}
  }
  return {
    ...jest.requireActual<object>('bullmq'),
    Queue: class extends Base {
      setGlobalConcurrency = jest.fn().mockResolvedValue(undefined);
      upsertJobScheduler = mockUpsert;
    },
    Worker: class extends Base {
      constructor(name: string, _process: unknown, opts: unknown) {
        super(name, opts);
        mockWorkerNames.push(name);
      }
    },
  };
});

@Processor('reports')
class ReportsProcessor extends DeadLetterProcessor {
  constructor(@InjectDeadLetterQueue('reports') dlq: Queue) {
    super(dlq);
  }
  protected handle(): Promise<void> {
    return Promise.resolve();
  }
}

@Module({
  imports: [QueueModule.registerQueue('reports')],
  providers: [ReportsProcessor],
})
class ReportsModule {}

describe('WorkerModule: conciliación periódica de la DLQ', () => {
  const root = WorkerModule.register({
    NODE_ENV: 'test',
    REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
    EMAIL_QUEUE_ATTEMPTS: 5,
    EMAIL_QUEUE_BACKOFF_MS: 5_000,
    EMAIL_DLQ_RETENTION_DAYS: 14,
  });

  beforeAll(() => {
    Logger.overrideLogger(false);
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });
  beforeEach(() => {
    mockUpsert.mockClear();
    mockWorkerNames.length = 0;
  });

  async function boot(imports: unknown[]) {
    const moduleRef = await Test.createTestingModule({
      imports: imports as never[],
    }).compile();
    await moduleRef.init();
    await new Promise((resolve) => setImmediate(resolve));
    return moduleRef;
  }

  it('planifica la cola de un processor de otro módulo sin registrarla a mano', async () => {
    const moduleRef = await boot([root, ReportsModule]);
    expect(
      moduleRef.get(DeadLetterReconcileScheduler).queueNames.sort(),
    ).toEqual(['email', 'reports']);
    expect(mockUpsert).toHaveBeenCalledTimes(2);
    expect(mockUpsert).toHaveBeenCalledWith(
      'reports',
      { every: 300_000 },
      expect.anything(),
    );
    expect(mockWorkerNames.sort()).toEqual([
      DEAD_LETTER_RECONCILE_QUEUE,
      'email',
      'reports',
    ]);
    await moduleRef.close();
  });

  it('sin ese módulo solo planifica la cola del correo (caso negativo)', async () => {
    const moduleRef = await boot([root]);
    expect(mockUpsert.mock.calls.map(([id]) => id as string)).toEqual([
      'email',
    ]);
    expect(mockWorkerNames.sort()).toEqual([
      DEAD_LETTER_RECONCILE_QUEUE,
      'email',
    ]);
    await moduleRef.close();
  });
});
