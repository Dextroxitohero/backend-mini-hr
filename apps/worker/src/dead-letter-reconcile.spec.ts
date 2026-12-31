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

@Processor('email')
class EmailProcessor extends DeadLetterProcessor {
  constructor(@InjectDeadLetterQueue('email') dlq: Queue) {
    super(dlq);
  }
  protected handle(): Promise<void> {
    return Promise.resolve();
  }
}

@Module({
  imports: [QueueModule.registerQueue('email')],
  providers: [EmailProcessor],
})
class EmailModule {}

describe('WorkerModule: conciliación periódica de la DLQ', () => {
  const root = WorkerModule.register({
    NODE_ENV: 'test',
    REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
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
    const moduleRef = await boot([root, EmailModule]);
    expect(moduleRef.get(DeadLetterReconcileScheduler).queueNames).toEqual([
      'email',
    ]);
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      'email',
      { every: 300_000 },
      expect.anything(),
    );
    expect(mockWorkerNames).toEqual(['email', DEAD_LETTER_RECONCILE_QUEUE]);
    await moduleRef.close();
  });

  it('sin colas de producto no planifica ni abre Workers (caso negativo)', async () => {
    const moduleRef = await boot([root]);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockWorkerNames).toEqual([]);
    await moduleRef.close();
  });
});
