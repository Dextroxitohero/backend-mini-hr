import { randomBytes, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { JsonLogger } from '@app/common';
import { wrapJobData } from '@app/queue';
import {
  EmailSecretsSweeper,
  SECRETS_SWEEP_INTERVAL_MS,
} from './email-secrets.sweeper';

const OTP = randomBytes(8).toString('hex');
const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
const MINUTE = 60_000;

type State = 'waiting' | 'prioritized' | 'delayed' | 'completed' | 'failed';
interface Stored {
  readonly state: State | 'active';
  data: unknown;
  readonly finishedOn?: number;
}

/** Lo guardado en Redis; cada lectura da copias, como BullMQ. */
class FakeQueue {
  readonly jobs: Stored[] = [];
  readonly updateData = jest.fn<Promise<void>, []>(() => Promise.resolve());

  seed(state: Stored['state'], expiresIn: number, finishedOn?: number): Stored {
    const payload = {
      idempotencyKey: randomUUID(),
      to: 'persona@example.invalid',
      template: 'otp',
      templateVersion: 1,
      variables: {},
      secrets: { otp: OTP },
      expiresAt: new Date(NOW + expiresIn).toISOString(),
    };
    const stored: Stored = {
      state,
      data: wrapJobData(payload, { requestId: 'req-1', tenantId: 'tenant-1' }),
      finishedOn,
    };
    this.jobs.push(stored);
    return stored;
  }

  private of(state: string): Stored[] {
    return this.jobs
      .filter((job) => job.state === state)
      .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0));
  }

  getJobCountByTypes = jest.fn((state: string) =>
    Promise.resolve(this.of(state).length),
  );

  getJobs = jest.fn(([state]: string[], start: number, end: number) =>
    Promise.resolve(
      this.of(state)
        .slice(start, end + 1)
        .map((stored) => ({
          data: structuredClone(stored.data),
          finishedOn: stored.finishedOn,
          updateData: async (data: unknown) => {
            await this.updateData();
            stored.data = data;
          },
        })) as unknown as Job[],
    ),
  );
}

const hasSecret = (job: Stored) => JSON.stringify(job.data).includes(OTP);
const hasRecipient = (job: Stored) =>
  JSON.stringify(job.data).includes('persona@example.invalid');

describe('EmailSecretsSweeper', () => {
  let lines: string[];
  let queue: FakeQueue;
  let sweeper: EmailSecretsSweeper;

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
    queue = new FakeQueue();
    sweeper = new EmailSecretsSweeper(queue as unknown as Queue);
  });
  afterEach(async () => {
    await sweeper.beforeApplicationShutdown();
    jest.useRealTimers();
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it.each(['completed', 'failed'] as const)(
    'al arrancar limpia los jobs %s aunque sean antiguos y no hayan caducado',
    async (state) => {
      const recent = queue.seed(state, 10 * MINUTE, NOW - 1);
      const old = queue.seed(state, 10 * MINUTE, NOW - 23 * 60 * MINUTE);
      sweeper.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(0);
      expect([recent, old].map(hasSecret)).toEqual([false, false]);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0])).toMatchObject({ cleaned: 2, errors: 0 });
      expect(lines[0]).not.toContain(OTP);
    },
  );

  it('de los enviados borra también la dirección, una sola vez (F-6)', async () => {
    const jobs = [
      queue.seed('completed', MINUTE, NOW),
      queue.seed('failed', MINUTE, NOW),
      queue.seed('waiting', MINUTE),
    ];
    await sweeper.sweep();
    expect(jobs.map(hasRecipient)).toEqual([false, true, true]);
    queue.updateData.mockClear();
    await sweeper.sweep();
    expect(queue.updateData).not.toHaveBeenCalled();
  });

  it.each(['waiting', 'prioritized', 'delayed'] as const)(
    'limpia un job %s cuando caduca, no antes',
    async (state) => {
      const job = queue.seed(state, 1.5 * MINUTE);
      sweeper.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(hasSecret(job)).toBe(true);
      await jest.advanceTimersByTimeAsync(MINUTE);
      expect(hasSecret(job)).toBe(false);
    },
  );

  it('no toca los jobs activos (caso negativo)', async () => {
    const job = queue.seed('active', -MINUTE);
    await sweeper.sweep();
    expect(hasSecret(job)).toBe(true);
  });

  it('un job terminado después del arranque se limpia en un minuto', async () => {
    sweeper.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(10);
    const job = queue.seed('completed', 10 * MINUTE, Date.now());
    await jest.advanceTimersByTimeAsync(SECRETS_SWEEP_INTERVAL_MS);
    expect(hasSecret(job)).toBe(false);
  });

  it('recorre todas las páginas la primera vez; después, solo lo reciente', async () => {
    for (let i = 0; i < 250; i++) {
      queue.seed('completed', MINUTE, NOW - 60 * MINUTE - i);
    }
    await sweeper.sweep();
    expect(queue.jobs.some(hasSecret)).toBe(false);
    expect(queue.getJobs).toHaveBeenCalledTimes(3);
    await sweeper.sweep();
    expect(queue.getJobs).toHaveBeenCalledTimes(4);
  });

  it('no se salta los antiguos si terminan jobs durante el repaso (L-1)', async () => {
    const oldest = queue.seed('completed', MINUTE, NOW - 60 * MINUTE);
    for (let i = 1; i < 100; i++) {
      queue.seed('completed', MINUTE, NOW - 60 * MINUTE + i);
    }
    // Termina uno entre el conteo y la lectura de la primera página.
    const { getJobs } = queue;
    const read = getJobs.getMockImplementation()!;
    getJobs.mockImplementationOnce((...args) => {
      queue.seed('completed', MINUTE, NOW);
      return read(...args);
    });
    await sweeper.sweep();
    expect(hasSecret(oldest)).toBe(false);
    expect(queue.jobs.some(hasSecret)).toBe(false);
  });

  it.each([
    ['dentro del margen de 5 min', 5 * MINUTE, false],
    ['fuera del margen', 5 * MINUTE + 1, true],
  ])(
    'un job terminado con el reloj atrasado, %s (L-3)',
    async (_name, behind, kept) => {
      await sweeper.sweep();
      const job = queue.seed('completed', 10 * MINUTE, NOW - behind);
      await sweeper.sweep();
      expect(hasSecret(job)).toBe(kept);
    },
  );

  it('unos datos no válidos se limpian una sola vez (L-2)', async () => {
    const job = queue.seed('completed', MINUTE, NOW);
    job.data = { otp: OTP };
    await sweeper.sweep();
    await sweeper.sweep();
    expect(job.data).toEqual({ invalid: true });
    expect(queue.updateData).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(1);
  });

  it('si un borrado falla sigue con los demás y lo repite, aunque sea antiguo', async () => {
    const jobs = [1, 2].map((hours) =>
      queue.seed('failed', MINUTE, NOW - hours * 60 * MINUTE),
    );
    queue.updateData.mockRejectedValueOnce(new Error('caído'));
    await sweeper.sweep();
    expect(jobs.map(hasSecret)).toEqual([true, false]);
    expect(JSON.parse(lines[0])).toMatchObject({ cleaned: 1, errors: 1 });
    await sweeper.sweep();
    expect(jobs.map(hasSecret)).toEqual([false, false]);
  });

  it('un error de lectura se registra saneado y no detiene los repasos', async () => {
    const job = queue.seed('completed', MINUTE, NOW - 60 * MINUTE);
    queue.getJobCountByTypes.mockRejectedValueOnce(
      new Error('redis://u:clave-sintetica@h caído'),
    );
    sweeper.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('No se pudo completar el repaso');
    expect(lines[0]).not.toContain('clave-sintetica');
    await jest.advanceTimersByTimeAsync(SECRETS_SWEEP_INTERVAL_MS);
    expect(hasSecret(job)).toBe(false);
  });

  it('dos repasos simultáneos comparten uno', async () => {
    queue.seed('completed', MINUTE, NOW);
    await Promise.all([sweeper.sweep(), sweeper.sweep()]);
    expect(queue.updateData).toHaveBeenCalledTimes(1);
  });

  it('al apagar espera al repaso en curso y no inicia otro', async () => {
    let release!: () => void;
    queue.updateData.mockReturnValueOnce(
      new Promise<void>((resolve) => (release = resolve)),
    );
    const job = queue.seed('completed', MINUTE, NOW);
    sweeper.onApplicationBootstrap();
    await jest.advanceTimersByTimeAsync(0);
    let closed = false;
    const closing = sweeper
      .beforeApplicationShutdown()
      .then(() => (closed = true));
    await jest.advanceTimersByTimeAsync(0);
    expect(closed).toBe(false);
    release();
    await closing;
    expect(hasSecret(job)).toBe(false);
    queue.getJobCountByTypes.mockClear();
    await jest.advanceTimersByTimeAsync(5 * MINUTE);
    expect(queue.getJobCountByTypes).not.toHaveBeenCalled();
  });
});
