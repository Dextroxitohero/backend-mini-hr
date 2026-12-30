import { Logger } from '@nestjs/common';
import { JsonLogger, RequestContext } from '@app/common';
import { DeadLetterProcessor, DeadLetterQueue, JobProducer } from '@app/queue';
import type { DeadLetterPayload } from '@app/queue';
import type { Job } from 'bullmq';

/**
 * Flujo del Worker sin Redis (BE-01-FIX-02): un request encola con
 * `JobProducer`; el processor falla en cada intento y el listener `failed`
 * (como lo invoca BullMQ tras cada fallo) mueve el job a la DLQ solo al
 * agotar intentos. Los logs JSON reales (`JsonLogger`) llevan el requestId y
 * ningún secreto. Todos los valores son sintéticos.
 */
const SECRET = 'clave-sintetica-flujo';
const SMTP_ERROR = `Invalid login smtp://buzon-sint:${SECRET}@smtp.example.test:587`;

class SendWelcomeProcessor extends DeadLetterProcessor<{ to: string }, void> {
  protected handle(): Promise<void> {
    return Promise.reject(new Error(SMTP_ERROR));
  }
  protected override now(): Date {
    return new Date(Date.UTC(2026, 11, 21, 10, 0, 0));
  }
}

/** DLQ en memoria con la deduplicación por `jobId` de BullMQ. */
function memoryDlq() {
  const jobs = new Map<
    string,
    {
      data: unknown;
      remove: () => Promise<void>;
      updateData: (data: unknown) => Promise<void>;
    }
  >();
  const queue = {
    name: 'email.dlq',
    add: jest.fn((_n: string, data: unknown, opts: { jobId: string }) => {
      if (!jobs.has(opts.jobId)) {
        jobs.set(opts.jobId, {
          data,
          remove: () => Promise.resolve(void jobs.delete(opts.jobId)),
          updateData: (next) =>
            Promise.resolve(void (jobs.get(opts.jobId)!.data = next)),
        });
      }
      return Promise.resolve({ id: opts.jobId });
    }),
    getJob: (id: string) => Promise.resolve(jobs.get(id)),
    getWaiting: () => Promise.resolve([...jobs.values()]),
  };
  return { queue, jobs };
}

describe('Worker: paso automático a la DLQ con contexto y saneado', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
        now: () => new Date(Date.UTC(2026, 11, 21, 10, 0, 0)),
      }),
    );
  });

  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  const parsed = () =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>);

  async function enqueue(requestId: string): Promise<unknown> {
    const add = jest.fn().mockResolvedValue({ id: '42' });
    await RequestContext.run({ requestId }, () =>
      new JobProducer({ add, name: 'email' }).enqueue('send-welcome', {
        to: 'persona@example.test',
      }),
    );
    return (add.mock.calls[0] as unknown[])[1];
  }

  /**
   * Simula BullMQ: `process` y, tras el fallo, `moveToFailed` (attemptsMade+1
   * y `finishedOn` solo si no reintenta: `attemptsMade + 1 >= attempts`)
   * seguido del evento `failed`.
   */
  async function runAttempts(
    processor: SendWelcomeProcessor,
    data: unknown,
    attempts: number,
  ): Promise<string[]> {
    const outcomes: string[] = [];
    for (let made = 0; made < attempts; made++) {
      const job = {
        id: '42',
        name: 'send-welcome',
        queueName: 'email',
        data,
        attemptsMade: made,
        opts: { attempts },
      } as unknown as Job;
      const error = await processor.process(job).then(
        () => undefined,
        (e: unknown) => e,
      );
      const retries = made + 1 < attempts;
      outcomes.push(
        await processor.onFailed(
          {
            ...job,
            attemptsMade: made + 1,
            ...(retries
              ? {}
              : { finishedOn: Date.UTC(2026, 11, 21, 10, 0, 0) }),
          } as Job,
          error,
        ),
      );
    }
    return outcomes;
  }

  it('intentos intermedios no tocan la DLQ; el final mueve una vez', async () => {
    const { queue, jobs } = memoryDlq();
    const processor = new SendWelcomeProcessor(queue as never);
    const data = await enqueue('req-sint-flujo-1');

    const outcomes = await runAttempts(processor, data, 3);

    expect(outcomes).toEqual(['not-final', 'not-final', 'moved']);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const stored = jobs.get('dl-42')!.data as DeadLetterPayload;
    expect(stored).toMatchObject({
      originalQueue: 'email',
      requestId: 'req-sint-flujo-1',
      attemptsMade: 3,
      maxAttempts: 3,
      failedReason: 'Invalid login smtp://***@smtp.example.test:587',
    });

    const entries = parsed();
    process.stdout.write(`[evidencia] ${lines[lines.length - 1]}\n`);
    expect(entries.map((e) => e.msg)).toEqual([
      'Job fallido',
      'Job fallido',
      'Job fallido',
      'Job movido a la DLQ',
    ]);
    for (const entry of entries) {
      expect(entry.requestId).toBe('req-sint-flujo-1');
      expect(entry).not.toHaveProperty('stack');
    }
    expect(entries[3]).toMatchObject({
      level: 'warn',
      queue: 'email',
      jobId: '42',
      attemptsMade: 3,
      deadLetterQueue: 'email.dlq',
      failedReason: 'Invalid login smtp://***@smtp.example.test:587',
    });
    expect(lines.join('\n')).not.toContain(SECRET);
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });

  it('notificación final repetida y concurrente: una sola entrada en la DLQ', async () => {
    const { queue, jobs } = memoryDlq();
    const processor = new SendWelcomeProcessor(queue as never);
    const data = await enqueue('req-sint-flujo-2');
    const finalJob = {
      id: '42',
      name: 'send-welcome',
      queueName: 'email',
      data,
      attemptsMade: 3,
      opts: { attempts: 3 },
      finishedOn: Date.UTC(2026, 11, 21, 10, 0, 0),
    } as unknown as Job;

    const outcomes = await Promise.all([
      processor.onFailed(finalJob, new Error(SMTP_ERROR)),
      processor.onFailed(finalJob, new Error(SMTP_ERROR)),
    ]);
    const again = await processor.onFailed(finalJob, new Error(SMTP_ERROR));

    expect([...outcomes, again].sort()).toEqual([
      'duplicate',
      'duplicate',
      'moved',
    ]);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(jobs.size).toBe(1);
    expect(parsed().every((e) => e.requestId === 'req-sint-flujo-2')).toBe(
      true,
    );
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('replay desde la DLQ conserva el requestId original del sobre', async () => {
    const { queue } = memoryDlq();
    const processor = new SendWelcomeProcessor(queue as never);
    const data = await enqueue('req-sint-flujo-3');
    await runAttempts(processor, data, 1);

    const original = {
      isFailed: jest.fn().mockResolvedValue(true),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    const target = {
      name: 'email',
      add: jest.fn().mockResolvedValue({ id: 'n1' }),
      getJob: jest.fn().mockResolvedValue(original),
    };
    await new DeadLetterQueue(queue as never).replay('42', target);

    expect(target.add).toHaveBeenCalledWith('send-welcome', data, {
      jobId: `replay-42-${Date.UTC(2026, 11, 21, 10, 0, 0)}`,
    });
    // El original sale de `failed` para que la conciliación no lo resucite.
    expect(target.getJob).toHaveBeenCalledWith('42');
    expect(original.remove).toHaveBeenCalledTimes(1);
    expect((data as { meta: { requestId: string } }).meta.requestId).toBe(
      'req-sint-flujo-3',
    );
  });
});
