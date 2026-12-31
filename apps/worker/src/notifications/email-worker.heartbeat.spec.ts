import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { JsonLogger } from '@app/common';
import type { EmailProcessor } from './email.processor';
import {
  EmailWorkerHeartbeat,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TTL_MS,
} from './email-worker.heartbeat';

const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);

describe('EmailWorkerHeartbeat', () => {
  let lines: string[];
  let running: boolean;
  let paused: boolean;
  const set = jest.fn<Promise<string>, unknown[]>();
  let heartbeat: EmailWorkerHeartbeat;

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    lines = [];
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
      }),
    );
    running = true;
    paused = false;
    set.mockReset().mockResolvedValue('OK');
    heartbeat = new EmailWorkerHeartbeat(
      {
        toKey: (type: string) => `mini-hr:email:${type}`,
        getBackend: () => ({ client: Promise.resolve({ set }) }),
      } as unknown as Queue,
      {
        worker: { isRunning: () => running, isPaused: () => paused },
      } as unknown as EmailProcessor,
    );
  });
  afterEach(() => {
    heartbeat.beforeApplicationShutdown();
    jest.useRealTimers();
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it('escribe una clave que caduca al arrancar y en cada intervalo, hasta cerrar', async () => {
    heartbeat.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(set.mock.calls).toEqual([
      // Literales: son los que usa el monitor.
      [
        'mini-hr:email:worker-heartbeat',
        '2026-12-31T12:00:00.000Z',
        { PX: 90_000 },
      ],
    ]);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(set).toHaveBeenCalledTimes(2);

    heartbeat.beforeApplicationShutdown();
    await jest.advanceTimersByTimeAsync(10 * HEARTBEAT_INTERVAL_MS);
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('tolera dos renovaciones perdidas', () => {
    expect(HEARTBEAT_TTL_MS).toBeGreaterThan(2 * HEARTBEAT_INTERVAL_MS);
  });

  it('no da señal si el Worker no consume la cola', async () => {
    running = false;
    await heartbeat.beat();
    running = true;
    paused = true;
    await heartbeat.beat();
    expect(set).not.toHaveBeenCalled();
  });

  it('un fallo de Redis se registra saneado y se vuelve a intentar', async () => {
    set.mockRejectedValueOnce(new Error('redis://u:clave-sintetica@h caído'));
    await expect(heartbeat.beat()).resolves.toBeUndefined();
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('clave-sintetica');
    await heartbeat.beat();
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('con una escritura pendiente no acumula otra', async () => {
    let release: () => void = () => undefined;
    set.mockReturnValueOnce(
      new Promise((resolve) => (release = () => resolve('OK'))),
    );
    const first = heartbeat.beat();
    await heartbeat.beat();
    release();
    await first;
    expect(set).toHaveBeenCalledTimes(1);
  });
});
