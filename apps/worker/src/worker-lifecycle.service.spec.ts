import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { WorkerLifecycleService } from './worker-lifecycle.service';

describe('WorkerLifecycleService', () => {
  let moduleRef: TestingModule;
  let service: WorkerLifecycleService;
  let logSpy: jest.SpyInstance;

  beforeEach(async () => {
    jest.useFakeTimers();
    logSpy = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
    moduleRef = await Test.createTestingModule({
      providers: [WorkerLifecycleService],
    }).compile();
    service = moduleRef.get(WorkerLifecycleService);
  });

  afterEach(() => {
    // Por si un caso dejó el intervalo activo: no debe quedar el event loop vivo.
    service.onApplicationShutdown();
    jest.clearAllTimers();
    jest.useRealTimers();
    logSpy.mockRestore();
  });

  it('no está activo antes del arranque', () => {
    expect(service.isRunning()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('al arrancar mantiene un intervalo vivo y lo registra', () => {
    service.onApplicationBootstrap();

    expect(service.isRunning()).toBe(true);
    expect(jest.getTimerCount()).toBe(1);
    expect(logSpy).toHaveBeenCalledWith('Worker iniciado');

    // El intervalo no hace trabajo: avanzar el reloj no cambia el estado.
    jest.advanceTimersByTime(180_000);
    expect(service.isRunning()).toBe(true);
    expect(jest.getTimerCount()).toBe(1);
  });

  it('al apagarse con señal libera el intervalo y registra la señal', () => {
    service.onApplicationBootstrap();
    service.onApplicationShutdown('SIGTERM');

    expect(service.isRunning()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    expect(logSpy).toHaveBeenLastCalledWith('Worker detenido (SIGTERM)');
  });

  it('al apagarse sin señal registra solo «Worker detenido»', () => {
    service.onApplicationBootstrap();
    service.onApplicationShutdown();

    expect(logSpy).toHaveBeenLastCalledWith('Worker detenido');
  });

  it('apagar sin haber arrancado o dos veces no falla', () => {
    expect(() => service.onApplicationShutdown('SIGINT')).not.toThrow();
    service.onApplicationBootstrap();
    service.onApplicationShutdown();
    expect(() => service.onApplicationShutdown()).not.toThrow();
    expect(service.isRunning()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('el ciclo de vida de Nest (init/close) lo arranca y lo detiene', async () => {
    await moduleRef.init();
    expect(service.isRunning()).toBe(true);

    await moduleRef.close();
    expect(service.isRunning()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });
});
