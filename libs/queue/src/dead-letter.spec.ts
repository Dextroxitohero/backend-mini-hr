import { UnrecoverableError } from 'bullmq';
import {
  DeadLetterQueue,
  MAX_FAILED_REASON_LENGTH,
  buildDeadLetter,
  deadLetterJobId,
  isFinalFailure,
} from './dead-letter';
import type { DeadLetterPayload } from './dead-letter';

type FakeJob = {
  id: string;
  name: string;
  data: unknown;
  attemptsMade: number;
  opts: { attempts?: number };
  queueName: string;
};

function job(overrides: Partial<FakeJob> = {}): FakeJob {
  return {
    id: '42',
    name: 'send-welcome',
    data: { to: 'persona@example.test' },
    attemptsMade: 5,
    opts: { attempts: 5 },
    queueName: 'email',
    ...overrides,
  };
}

/** Cola en memoria con la parte de la API de BullMQ que usa DeadLetterQueue. */
class FakeQueue {
  readonly jobs = new Map<
    string,
    { id: string; name: string; data: unknown; remove: () => Promise<void> }
  >();
  private seq = 0;

  constructor(readonly name: string) {}

  add(name: string, data: unknown, opts: { jobId?: string } = {}) {
    const id = opts.jobId ?? `n${++this.seq}`;
    if (!this.jobs.has(id)) {
      this.jobs.set(id, {
        id,
        name,
        data,
        remove: () => Promise.resolve(void this.jobs.delete(id)),
      });
    }
    return Promise.resolve(this.jobs.get(id)!);
  }

  getJob(id: string) {
    return Promise.resolve(this.jobs.get(id));
  }

  getWaiting(start: number, end: number) {
    return Promise.resolve([...this.jobs.values()].slice(start, end + 1));
  }
}

const NOW = new Date(Date.UTC(2026, 11, 17, 6, 0, 0));

function dlqFor(queue: FakeQueue) {
  return new DeadLetterQueue(queue as never);
}

describe('isFinalFailure', () => {
  it('no es definitivo mientras queden intentos', () => {
    expect(isFinalFailure(job({ attemptsMade: 4 }), new Error('x'))).toBe(
      false,
    );
  });

  it('es definitivo al agotar los intentos', () => {
    expect(isFinalFailure(job({ attemptsMade: 5 }), new Error('x'))).toBe(true);
  });

  it('UnrecoverableError es definitivo en el primer intento', () => {
    expect(
      isFinalFailure(job({ attemptsMade: 1 }), new UnrecoverableError('no')),
    ).toBe(true);
  });

  it('sin attempts configurado, un fallo es definitivo', () => {
    expect(
      isFinalFailure(job({ attemptsMade: 1, opts: {} }), new Error()),
    ).toBe(true);
  });
});

describe('buildDeadLetter', () => {
  it('guarda contexto del fallo sin stack trace', () => {
    const error = new TypeError('falló el envío');
    const payload = buildDeadLetter(job(), error, NOW);

    expect(payload).toEqual({
      originalQueue: 'email',
      originalJobId: '42',
      name: 'send-welcome',
      data: { to: 'persona@example.test' },
      attemptsMade: 5,
      errorName: 'TypeError',
      failedReason: 'falló el envío',
      failedAt: '2026-12-17T06:00:00.000Z',
    });
    expect(JSON.stringify(payload)).not.toContain('at ');
  });

  it('trunca motivos largos', () => {
    const payload = buildDeadLetter(job(), new Error('x'.repeat(2000)), NOW);
    expect(payload.failedReason).toHaveLength(MAX_FAILED_REASON_LENGTH + 1);
  });
});

describe('DeadLetterQueue', () => {
  it('ignora fallos que se van a reintentar', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const moved = await dlqFor(dlqQueue).handleFailed(
      job({ attemptsMade: 2 }),
      new Error('temporal'),
      NOW,
    );
    expect(moved).toBe(false);
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('ignora el evento sin job (BullMQ puede emitirlo así)', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    expect(await dlqFor(dlqQueue).handleFailed(undefined, new Error())).toBe(
      false,
    );
  });

  it('mueve el fallo definitivo una sola vez, con id determinista', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const dlq = dlqFor(dlqQueue);

    expect(await dlq.handleFailed(job(), new Error('caído'), NOW)).toBe(true);
    expect(await dlq.handleFailed(job(), new Error('caído'), NOW)).toBe(true);

    expect([...dlqQueue.jobs.keys()]).toEqual([deadLetterJobId('42')]);
    const listed = await dlq.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject<Partial<DeadLetterPayload>>({
      originalJobId: '42',
      failedReason: 'caído',
    });
  });

  it('reprocesa: reencola en la cola original y lo quita de la DLQ', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const target = new FakeQueue('email');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    const newId = await dlq.replay('42', target as never);

    expect(dlqQueue.jobs.size).toBe(0);
    expect(target.jobs.get(newId)).toMatchObject({
      name: 'send-welcome',
      data: { to: 'persona@example.test' },
    });
  });

  it('no reprocesa hacia una cola distinta de la original', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    await expect(
      dlq.replay('42', new FakeQueue('reports') as never),
    ).rejects.toThrow('no coincide');
    expect(dlqQueue.jobs.size).toBe(1);
  });

  it('falla al reprocesar un job que no está en la DLQ', async () => {
    await expect(
      dlqFor(new FakeQueue('email.dlq')).replay(
        '999',
        new FakeQueue('email') as never,
      ),
    ).rejects.toThrow('no está en la DLQ');
  });

  it('descarta jobs de la DLQ', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    expect(await dlq.discard('42')).toBe(true);
    expect(await dlq.discard('42')).toBe(false);
    expect(dlqQueue.jobs.size).toBe(0);
  });
});
