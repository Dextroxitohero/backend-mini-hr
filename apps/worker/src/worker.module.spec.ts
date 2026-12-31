import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WorkerLifecycleService } from './worker-lifecycle.service';
import { WorkerModule } from './worker.module';

// URL sintética: sin colas registradas, BullMQ no abre conexión a Redis.
const config = {
  NODE_ENV: 'test',
  REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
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
