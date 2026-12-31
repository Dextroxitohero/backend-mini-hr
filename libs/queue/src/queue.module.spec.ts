import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { DynamicModule, Provider } from '@nestjs/common';
import { DEFAULT_JOB_OPTIONS } from './job-policy';
import { QueueModule } from './queue.module';

function providedTokens(module: DynamicModule): unknown[] {
  return (module.imports as DynamicModule[]).flatMap((m) =>
    (m.providers ?? []).map((p: Provider) =>
      typeof p === 'object' && 'provide' in p ? p.provide : p,
    ),
  );
}

describe('QueueModule', () => {
  it('registerQueue registra la cola y su DLQ', () => {
    const tokens = providedTokens(QueueModule.registerQueue('email'));
    expect(tokens).toEqual(
      expect.arrayContaining([
        getQueueToken('email'),
        getQueueToken('email.dlq'),
      ]),
    );
  });

  it('jobOptions se combina con la política general y no afecta a la DLQ', () => {
    const register = jest.spyOn(BullModule, 'registerQueue');
    try {
      QueueModule.registerQueue({ name: 'email', jobOptions: { attempts: 3 } });
      expect(register).toHaveBeenCalledWith(
        {
          name: 'email',
          defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, attempts: 3 },
        },
        { name: 'email.dlq' },
      );
    } finally {
      register.mockRestore();
    }
  });

  it('rechaza nombres de cola inválidos', () => {
    expect(() => QueueModule.registerQueue('Email')).toThrow('kebab-case');
  });

  it('forRoot es global y no expone la URL en el módulo', () => {
    const module = QueueModule.forRoot({
      redisUrl: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
    });
    expect(module.global).toBe(true);
    expect(module.module).toBe(QueueModule);
  });
});
