import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WorkerLifecycleService } from './worker-lifecycle.service';
import { WorkerModule } from './worker.module';

// Sin Redis: Queue y Worker de BullMQ sustituidos por dobles.
jest.mock('bullmq', () => {
  class Base {
    on = jest.fn();
    close = jest.fn().mockResolvedValue(undefined);
    setGlobalConcurrency = jest.fn().mockResolvedValue(undefined);
    upsertJobScheduler = jest.fn().mockResolvedValue(undefined);
    getJobCountByTypes = jest.fn().mockResolvedValue(0);
  }
  return {
    ...jest.requireActual<object>('bullmq'),
    Queue: class extends Base {
      constructor(
        readonly name: string,
        readonly opts: unknown,
      ) {
        super();
      }
    },
    Worker: class extends Base {
      constructor(readonly name: string) {
        super();
      }
    },
  };
});

// URL sintética.
const config = {
  NODE_ENV: 'test',
  REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
  EMAIL_QUEUE_ATTEMPTS: 5,
  EMAIL_QUEUE_BACKOFF_MS: 5_000,
  EMAIL_DLQ_RETENTION_DAYS: 14,
} as const;

describe('WorkerModule', () => {
  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it('compila el módulo raíz con QueueModule y sin HTTP', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule.register(config)],
    }).compile();

    expect(moduleRef.get(WorkerModule)).toBeInstanceOf(WorkerModule);
    await moduleRef.close();
  });

  it('queda activo al iniciar y libera el event loop al cerrar', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule.register(config)],
    }).compile();
    await moduleRef.init();

    const lifecycle = moduleRef.get(WorkerLifecycleService);
    expect(lifecycle.isRunning()).toBe(true);

    await moduleRef.close();
    expect(lifecycle.isRunning()).toBe(false);
  });
});
