import { UnrecoverableError } from 'bullmq';
import {
  DeadLetterQueue,
  MAX_FAILED_REASON_LENGTH,
  buildDeadLetter,
  deadLetterJobId,
  isFinalFailure,
} from './dead-letter';
import type { DeadLetterPayload } from './dead-letter';
import { wrapJobData } from './job-context';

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
    const data = wrapJobData(
      { to: 'persona@example.test' },
      { requestId: 'req-sint-1', tenantId: null },
    );
    const payload = buildDeadLetter(job({ data }), error, NOW);

    expect(payload).toEqual({
      originalQueue: 'email',
      originalJobId: '42',
      name: 'send-welcome',
      data,
      requestId: 'req-sint-1',
      tenantId: null,
      attemptsMade: 5,
      maxAttempts: 5,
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

describe('DeadLetterQueue.moveToDeadLetter (BE-01-FIX-02)', () => {
  const SECRET = 'clave-sintetica-456';
  const envelope = () =>
    wrapJobData(
      { to: 'persona@example.test' },
      { requestId: 'req-sint-dlq', tenantId: null },
    );

  it('intento intermedio → not-final, sin tocar la DLQ', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const getJob = jest.spyOn(dlqQueue, 'getJob');
    const outcome = await dlqFor(dlqQueue).moveToDeadLetter(
      job({ attemptsMade: 3 }),
      new Error('temporal'),
    );
    expect(outcome).toBe('not-final');
    expect(getJob).not.toHaveBeenCalled();
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('último intento → moved, con requestId, cola, intento y motivo saneado', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const data = envelope();
    const outcome = await dlqFor(dlqQueue).moveToDeadLetter(
      job({ data }),
      new Error(`fallo smtp://buzon-sint:${SECRET}@smtp.example.test`),
      { now: NOW },
    );
    expect(outcome).toBe('moved');
    const stored = dlqQueue.jobs.get(deadLetterJobId('42'))!
      .data as DeadLetterPayload;
    expect(stored).toMatchObject({
      originalQueue: 'email',
      requestId: 'req-sint-dlq',
      attemptsMade: 5,
      maxAttempts: 5,
      failedReason: 'fallo smtp://***@smtp.example.test',
      data,
    });
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });

  it('usa el contexto ya restaurado si se le pasa', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    await dlqFor(dlqQueue).moveToDeadLetter(job(), new Error('x'), {
      context: { requestId: 'req-ctx', tenantId: 'tenant-sint' },
    });
    expect(
      (dlqQueue.jobs.get('dl-42')!.data as DeadLetterPayload).requestId,
    ).toBe('req-ctx');
  });

  it('notificación repetida → duplicate, sin segundo add', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const add = jest.spyOn(dlqQueue, 'add');
    const dlq = dlqFor(dlqQueue);
    expect(await dlq.moveToDeadLetter(job(), new Error('x'))).toBe('moved');
    expect(await dlq.moveToDeadLetter(job(), new Error('x'))).toBe('duplicate');
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('notificaciones concurrentes → un solo add', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const add = jest.spyOn(dlqQueue, 'add');
    const dlq = dlqFor(dlqQueue);
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => dlq.moveToDeadLetter(job(), new Error('x'))),
    );
    expect(outcomes.sort()).toEqual(['duplicate', 'duplicate', 'moved']);
    expect(add).toHaveBeenCalledTimes(1);
    expect(dlqQueue.jobs.size).toBe(1);
  });

  it('DLQ de otra cola → rechaza sin escribir (caso negativo)', async () => {
    const dlqQueue = new FakeQueue('reports.dlq');
    await expect(
      dlqFor(dlqQueue).moveToDeadLetter(job(), new Error('x')),
    ).rejects.toThrow('no corresponde');
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('evento sin job o sin id → ignored', async () => {
    const dlq = dlqFor(new FakeQueue('email.dlq'));
    expect(await dlq.moveToDeadLetter(undefined, new Error())).toBe('ignored');
    expect(
      await dlq.moveToDeadLetter(
        job({ id: undefined as unknown as string }),
        new Error(),
      ),
    ).toBe('ignored');
  });

  it('si add falla, rechaza y un reintento posterior puede mover', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const dlq = dlqFor(dlqQueue);
    jest.spyOn(dlqQueue, 'add').mockRejectedValueOnce(new Error('redis caído'));
    await expect(dlq.moveToDeadLetter(job(), new Error('x'))).rejects.toThrow(
      'redis caído',
    );
    expect(await dlq.moveToDeadLetter(job(), new Error('x'))).toBe('moved');
  });

  it('replay conserva el requestId del sobre', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const target = new FakeQueue('email');
    const dlq = dlqFor(dlqQueue);
    await dlq.moveToDeadLetter(job({ data: envelope() }), new Error('x'));
    const newId = await dlq.replay('42', target as never);
    expect(target.jobs.get(newId)!.data).toEqual(envelope());
  });
});
