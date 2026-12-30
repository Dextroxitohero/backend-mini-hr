import { EventEmitter } from 'node:events';
import { Injectable, Logger } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigValidationError, loadConfig } from '@app/config';
import { armShutdownDeadline } from './shutdown-deadline';
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  workerProcessConfigSchema,
} from './worker-config';

/** Proceso de mentira: ni señales reales ni salida del proceso de Jest. */
class FakeProcess extends EventEmitter {
  readonly exit = jest.fn();
}

/** Como una cola de BullMQ con Redis caído: `close()` no se resuelve. */
@Injectable()
class HungQueue implements OnApplicationShutdown {
  readonly close = jest.fn(() => new Promise<void>(() => undefined));
  onApplicationShutdown(): Promise<void> {
    return this.close();
  }
}

describe('armShutdownDeadline', () => {
  const timeoutMs = 5_000;
  let target: FakeProcess;
  let warn: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    target = new FakeProcess();
    warn = jest.fn();
    armShutdownDeadline({
      timeoutMs,
      logger: { warn },
      process: target as never,
    });
  });
  afterEach(() => jest.useRealTimers());

  it('close() que nunca termina: avisa y sale al vencer el plazo', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [HungQueue],
    }).compile();
    Logger.overrideLogger(false);
    let closed = false;
    target.on('SIGTERM', () => {
      void moduleRef.close().then(() => (closed = true));
    });

    target.emit('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));
    expect(moduleRef.get(HungQueue).close).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(timeoutMs - 1);
    expect(target.exit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(closed).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ signal: 'SIGTERM', timeoutMs }),
      'Shutdown',
    );
    expect(target.exit).toHaveBeenCalledWith(1);
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it('otra señal durante el cierre no reinicia el plazo', () => {
    target.emit('SIGTERM');
    jest.advanceTimersByTime(timeoutMs - 1);
    target.emit('SIGINT');
    jest.advanceTimersByTime(1);
    expect(target.exit).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(timeoutMs);
    expect(target.exit).toHaveBeenCalledTimes(1);
  });

  it('sin señal no sale nunca (caso negativo)', () => {
    jest.advanceTimersByTime(10 * timeoutMs);
    expect(target.exit).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('no deja listener de la señal recibida: Nest la reenvía para terminar', () => {
    expect(target.listenerCount('SIGTERM')).toBe(1);
    target.emit('SIGTERM');
    expect(target.listenerCount('SIGTERM')).toBe(0);
  });

  it('sale aunque falle el log', () => {
    warn.mockImplementation(() => {
      throw new Error('stdout cerrado');
    });
    target.emit('SIGTERM');
    expect(() => jest.advanceTimersByTime(timeoutMs)).toThrow('stdout');
    expect(target.exit).toHaveBeenCalledWith(1);
  });
});

describe('WORKER_SHUTDOWN_TIMEOUT_MS', () => {
  const env = {
    NODE_ENV: 'test',
    REDIS_URL: 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0',
  };

  it('usa el valor por defecto o el del entorno', () => {
    expect(loadConfig(workerProcessConfigSchema, env)).toMatchObject({
      WORKER_SHUTDOWN_TIMEOUT_MS: DEFAULT_SHUTDOWN_TIMEOUT_MS,
    });
    expect(
      loadConfig(workerProcessConfigSchema, {
        ...env,
        WORKER_SHUTDOWN_TIMEOUT_MS: '20000',
      }),
    ).toMatchObject({ WORKER_SHUTDOWN_TIMEOUT_MS: 20_000 });
  });

  it.each(['0', '999', '300001', '1.5', 'nunca'])(
    'rechaza %s (caso negativo)',
    (value) => {
      expect(() =>
        loadConfig(workerProcessConfigSchema, {
          ...env,
          WORKER_SHUTDOWN_TIMEOUT_MS: value,
        }),
      ).toThrow(ConfigValidationError);
    },
  );
});
