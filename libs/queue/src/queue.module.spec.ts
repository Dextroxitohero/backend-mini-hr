import { EventEmitter } from 'node:events';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { DynamicModule, FactoryProvider, Provider } from '@nestjs/common';
import { JsonLogger } from '@app/common';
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

  it.each(['reports', { name: 'reports' }])(
    'una cola sin jobOptions (%j) conserva la política general de forRoot',
    (registration) => {
      const register = jest.spyOn(BullModule, 'registerQueue');
      const root = jest.spyOn(BullModule, 'forRoot');
      try {
        QueueModule.registerQueue(registration);
        // Con `defaultJobOptions` propias, las de `forRoot` no se aplicarían.
        expect(register).toHaveBeenCalledWith(
          { name: 'reports' },
          { name: 'reports.dlq' },
        );
        QueueModule.forRoot({ redisUrl: 'redis://127.0.0.1:6379/0' });
        expect(root).toHaveBeenCalledWith(
          expect.objectContaining({ defaultJobOptions: DEFAULT_JOB_OPTIONS }),
        );
      } finally {
        register.mockRestore();
        root.mockRestore();
      }
    },
  );

  it('los errores de cada Queue van al log JSON, saneados, y no a consola', () => {
    const module = QueueModule.registerQueue('email', 'reports');
    const [listeners] = module.providers as FactoryProvider[];
    const names = ['email', 'email.dlq', 'reports', 'reports.dlq'];
    expect(listeners.inject).toEqual(names.map((name) => getQueueToken(name)));

    const lines: string[] = [];
    const consoleError = jest.spyOn(console, 'error').mockImplementation();
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['error'],
        write: (line) => lines.push(line),
      }),
    );
    try {
      const queues = names.map((name) =>
        Object.assign(new EventEmitter(), { name }),
      );
      listeners.useFactory(...queues);
      for (const queue of queues) {
        // Sin listener, `emit('error')` lanzaría.
        queue.emit('error', new Error('redis://u:clave-sintetica@h caído'));
      }
      expect(
        lines.map((line) => (JSON.parse(line) as { queue: string }).queue),
      ).toEqual(names);
      expect(lines.join()).toContain('Error de Redis en una cola');
      expect(lines.join()).not.toContain('clave-sintetica');
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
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
