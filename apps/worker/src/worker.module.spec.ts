import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { WorkerLifecycleService } from './worker-lifecycle.service';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  beforeAll(() => {
    Logger.overrideLogger(false);
  });

  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it('compila el módulo raíz sin HTTP', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();

    expect(moduleRef.get(WorkerModule)).toBeInstanceOf(WorkerModule);
    await moduleRef.close();
  });

  it('queda activo al iniciar y libera el event loop al cerrar', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await moduleRef.init();

    const lifecycle = moduleRef.get(WorkerLifecycleService);
    expect(lifecycle.isRunning()).toBe(true);

    await moduleRef.close();
    expect(lifecycle.isRunning()).toBe(false);
  });
});
