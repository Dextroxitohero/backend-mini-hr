import { UnrecoverableError } from 'bullmq';
import {
  DeadLetterQueue,
  MAX_FAILED_REASON_LENGTH,
  buildDeadLetter,
  deadLetterJobId,
  isFinalFailure,
  replayJobId,
} from './dead-letter';
import type { DeadLetterPayload } from './dead-letter';
import { contextOfJob, generatedRequestId, wrapJobData } from './job-context';

type FakeJob = {
  id: string;
  name: string;
  data: unknown;
  attemptsMade: number;
  opts: { attempts?: number };
  queueName: string;
  finishedOn?: number;
};

const FINISHED_ON = Date.UTC(2026, 11, 17, 5, 59, 0);

/** Por defecto, fallo definitivo tal como lo deja BullMQ (`finishedOn` fijado). */
function job(overrides: Partial<FakeJob> = {}): FakeJob {
  return {
    id: '42',
    name: 'send-welcome',
    data: { to: 'persona@example.test' },
    attemptsMade: 5,
    opts: { attempts: 5 },
    queueName: 'email',
    finishedOn: FINISHED_ON,
    ...overrides,
  };
}

/** Fallo que BullMQ va a reintentar: sin `finishedOn`. */
const retrying = (attemptsMade: number) =>
  job({ attemptsMade, finishedOn: undefined });

type StoredJob = {
  id: string;
  name: string;
  data: unknown;
  queueName: string;
  state: 'waiting' | 'failed' | 'active';
  attemptsMade: number;
  opts: { attempts?: number };
  failedReason?: string;
  stacktrace?: string[];
  finishedOn?: number;
  timestamp?: number;
  remove: () => Promise<void>;
  isFailed: () => Promise<boolean>;
  updateData: (data: unknown) => Promise<void>;
};

/** Cola en memoria con la parte de la API de BullMQ que usa DeadLetterQueue. */
class FakeQueue {
  readonly jobs = new Map<string, StoredJob>();
  private seq = 0;

  constructor(readonly name: string) {}

  private store(id: string, fields: Partial<StoredJob>): StoredJob {
    const stored: StoredJob = {
      id,
      name: 'send-welcome',
      data: undefined,
      queueName: this.name,
      state: 'waiting',
      attemptsMade: 0,
      opts: {},
      remove: () => Promise.resolve(void this.jobs.delete(id)),
      isFailed: () => Promise.resolve(stored.state === 'failed'),
      updateData: (next) => Promise.resolve(void (stored.data = next)),
      ...fields,
    };
    this.jobs.set(id, stored);
    return stored;
  }

  add(
    name: string,
    data: unknown,
    opts: { jobId?: string; timestamp?: number } = {},
  ) {
    const id = opts.jobId ?? `n${++this.seq}`;
    if (!this.jobs.has(id)) {
      this.store(id, { name, data, timestamp: opts.timestamp ?? Date.now() });
    }
    return Promise.resolve(this.jobs.get(id)!);
  }

  /** Simula un job que BullMQ dejó en `failed` (con o sin `finishedOn`). */
  seedFailed(id: string, fields: Partial<StoredJob> = {}): StoredJob {
    return this.store(id, {
      data: { to: 'persona@example.test' },
      state: 'failed',
      attemptsMade: 5,
      opts: { attempts: 5 },
      failedReason: 'caído',
      finishedOn: FINISHED_ON,
      ...fields,
    });
  }

  getJob(id: string) {
    return Promise.resolve(this.jobs.get(id));
  }

  getWaiting(start: number, end: number) {
    return Promise.resolve(
      [...this.jobs.values()]
        .filter((j) => j.state === 'waiting')
        .slice(start, end + 1),
    );
  }

  /** Como BullMQ en `wait`: por la fecha del job. */
  clean(grace: number, _limit: number, type: string) {
    const old = [...this.jobs.values()].filter(
      (j) => j.state === type + 'ing' && j.timestamp! <= Date.now() - grace,
    );
    for (const { id } of old) this.jobs.delete(id);
    return Promise.resolve(old.map(({ id }) => id));
  }

  getFailedCount() {
    return Promise.resolve(
      [...this.jobs.values()].filter((j) => j.state === 'failed').length,
    );
  }

  /** Como BullMQ: los más recientes primero. */
  getFailed(start: number, end: number) {
    return Promise.resolve(
      [...this.jobs.values()]
        .filter((j) => j.state === 'failed')
        .reverse()
        .slice(start, end + 1),
    );
  }
}

const NOW = new Date(Date.UTC(2026, 11, 17, 6, 0, 0));

function dlqFor(queue: FakeQueue) {
  return new DeadLetterQueue(queue as never);
}

describe('isFinalFailure (decisión real de BullMQ)', () => {
  it('no es definitivo si BullMQ lo reintenta (sin finishedOn)', () => {
    expect(isFinalFailure(retrying(4), new Error('x'))).toBe(false);
  });

  it('es definitivo cuando moveToFailed fijó finishedOn', () => {
    expect(isFinalFailure(job({ attemptsMade: 5 }), new Error('x'))).toBe(true);
  });

  it('backoff -1 o maxStartedAttempts: definitivo aunque queden intentos', () => {
    expect(isFinalFailure(job({ attemptsMade: 1 }), new Error('x'))).toBe(true);
  });

  it('no recalcula con attemptsMade >= attempts (caso negativo)', () => {
    expect(isFinalFailure(retrying(5), new Error('x'))).toBe(false);
    expect(
      isFinalFailure(job({ attemptsMade: 5, finishedOn: 0 }), new Error('x')),
    ).toBe(false);
  });

  it('UnrecoverableError es definitivo aunque falte finishedOn', () => {
    expect(isFinalFailure(retrying(1), new UnrecoverableError('no'))).toBe(
      true,
    );
    const named = new Error('no');
    named.name = 'UnrecoverableError';
    expect(isFinalFailure(retrying(1), named)).toBe(true);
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
      retrying(2),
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
    target.seedFailed('42');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    const newId = await dlq.replay('42', target as never);

    expect(dlqQueue.jobs.size).toBe(0);
    // El original sale de `failed`: la conciliación no lo resucita.
    expect(target.jobs.has('42')).toBe(false);
    expect(await dlq.reconcile(target as never)).toMatchObject({ moved: 0 });
    expect(target.jobs.get(newId)).toMatchObject({
      name: 'send-welcome',
      // No traía sobre: ahora viaja con el requestId de la entrada.
      data: { payload: { to: 'persona@example.test' } },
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

  it('descarta jobs de la DLQ y retira el original de failed', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const source = new FakeQueue('email');
    source.seedFailed('42');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    expect(await dlq.discard('42', source as never)).toBe(true);
    expect(await dlq.discard('42', source as never)).toBe(false);
    expect(dlqQueue.jobs.size).toBe(0);
    expect(source.jobs.size).toBe(0);
    // Tras descartar, la conciliación no vuelve a crear dl-42.
    expect(await dlq.reconcile(source as never)).toMatchObject({
      scanned: 0,
      moved: 0,
    });
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('discard no toca un original que ya no está en failed', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const source = new FakeQueue('email');
    source.seedFailed('42', { state: 'active' });
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);

    expect(await dlq.discard('42', source as never)).toBe(true);
    expect(source.jobs.has('42')).toBe(true);
  });

  it('discard con una cola que no es la de la DLQ → rechaza (caso negativo)', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);
    await expect(
      dlq.discard('42', new FakeQueue('reports') as never),
    ).rejects.toThrow('no corresponde');
    expect(dlqQueue.jobs.size).toBe(1);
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
      retrying(3),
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

  it.each<[string, unknown, string | null]>([
    ['sin sobre', { to: 'persona@example.test' }, null],
    [
      'con un requestId inválido',
      {
        v: 1,
        meta: { requestId: 'no válido', tenantId: 'tenant-1' },
        payload: { to: 'persona@example.test' },
      },
      'tenant-1',
    ],
  ])(
    'job %s: la DLQ y el replay conservan el requestId de sus intentos',
    async (_name, data, tenantId) => {
      const dlqQueue = new FakeQueue('email.dlq');
      const target = new FakeQueue('email');
      const dlq = dlqFor(dlqQueue);
      const failed = job({ data });
      const { requestId } = contextOfJob(failed);

      await dlq.moveToDeadLetter(failed, new Error('x'));
      const entry = dlqQueue.jobs.get('dl-42')!.data as DeadLetterPayload;
      expect(entry).toMatchObject({ requestId, tenantId, data });
      expect(requestId).toBe(generatedRequestId(failed));

      const newId = await dlq.replay('42', target as never);
      expect(target.jobs.get(newId)!.data).toEqual(
        wrapJobData({ to: 'persona@example.test' }, { requestId, tenantId }),
      );
    },
  );

  it.each<[string, unknown]>([
    [
      'posterior',
      {
        v: 2,
        meta: { requestId: 'req-v2', tenantId: 'tenant-1' },
        payload: { to: 'persona@example.test' },
      },
    ],
    ['anterior', { v: 0, meta: { tenantId: 'tenant-1' }, payload: {} }],
    ['sin `payload`', { v: 3, meta: { tenant: 'tenant-1' }, body: {} }],
  ])(
    'replay de un sobre de otra versión (%s): datos intactos',
    async (_name, data) => {
      const dlqQueue = new FakeQueue('email.dlq');
      const target = new FakeQueue('email');
      const dlq = dlqFor(dlqQueue);
      await dlq.moveToDeadLetter(
        job({ data: structuredClone(data) }),
        new Error('x'),
      );
      const newId = await dlq.replay('42', target as never);
      expect(target.jobs.get(newId)!.data).toEqual(data);
    },
  );

  it.each<[string, unknown]>([
    ['`v` sin `meta`', { v: 2, to: 'persona@example.test' }],
    ['`meta` nulo', { v: 2, meta: null, payload: {} }],
    ['`v` que no es un número', { v: 'x', meta: {}, payload: {} }],
    ['`meta` sin `v`', { meta: { tenantId: 'tenant-1' } }],
    ['`v: 1` sin `payload`', { v: 1, meta: { tenantId: 'tenant-1' } }],
    ['nulos', null],
  ])(
    'replay de datos de negocio con %s: viajan en un sobre, sin tenant',
    async (_name, data) => {
      const dlqQueue = new FakeQueue('email.dlq');
      const target = new FakeQueue('email');
      const dlq = dlqFor(dlqQueue);
      const failed = job({ data });
      const { requestId } = contextOfJob(failed);
      await dlq.moveToDeadLetter(failed, new Error('x'));
      const newId = await dlq.replay('42', target as never);
      expect(target.jobs.get(newId)!.data).toEqual(
        wrapJobData(data, { requestId, tenantId: null }),
      );
    },
  );

  it('replay: el requestId válido del sobre prevalece sobre el de la entrada', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const target = new FakeQueue('email');
    const dlq = dlqFor(dlqQueue);
    await dlq.moveToDeadLetter(job({ data: envelope() }), new Error('x'));
    const stored = dlqQueue.jobs.get('dl-42')!;
    stored.data = { ...(stored.data as DeadLetterPayload), requestId: 'otro' };
    const newId = await dlq.replay('42', target as never);
    expect(target.jobs.get(newId)!.data).toEqual(envelope());
  });

  it('replay de una entrada sin requestId válido: datos intactos', async () => {
    const dlqQueue = new FakeQueue('email.dlq');
    const target = new FakeQueue('email');
    const dlq = dlqFor(dlqQueue);
    await dlq.moveToDeadLetter(job(), new Error('x'));
    const stored = dlqQueue.jobs.get('dl-42')!;
    stored.data = {
      ...(stored.data as DeadLetterPayload),
      requestId: 'no válido',
    };
    const newId = await dlq.replay('42', target as never);
    expect(target.jobs.get(newId)!.data).toEqual(job().data);
  });
});

describe('DeadLetterQueue.replay ante una caída (BE-01-FIX-04)', () => {
  const REPLAY_ID = `replay-42-${NOW.getTime()}`;

  async function setup() {
    const dlqQueue = new FakeQueue('email.dlq');
    const target = new FakeQueue('email');
    target.seedFailed('42');
    const dlq = dlqFor(dlqQueue);
    await dlq.handleFailed(job(), new Error('caído'), NOW);
    return { dlqQueue, target, dlq, entry: dlqQueue.jobs.get('dl-42')! };
  }
  const replays = (target: FakeQueue) =>
    [...target.jobs.keys()].filter((id) => id.startsWith('replay-'));

  it('cae tras encolar, antes de anotarlo: repetir no duplica el job', async () => {
    const { dlqQueue, target, dlq, entry } = await setup();
    jest.spyOn(entry, 'updateData').mockRejectedValueOnce(new Error('caída'));

    await expect(dlq.replay('42', target as never)).rejects.toThrow('caída');
    expect(replays(target)).toEqual([REPLAY_ID]);
    expect(dlqQueue.jobs.size).toBe(1);

    expect(await dlq.replay('42', target as never)).toBe(REPLAY_ID);
    expect(replays(target)).toEqual([REPLAY_ID]);
    expect(target.jobs.has('42')).toBe(false);
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('cae antes de quitar la entrada y el reintento ya terminó y se borró: no se reencola', async () => {
    const { dlqQueue, target, dlq, entry } = await setup();
    const add = jest.spyOn(target, 'add');
    jest.spyOn(entry, 'remove').mockRejectedValueOnce(new Error('caída'));

    await expect(dlq.replay('42', target as never)).rejects.toThrow('caída');
    target.jobs.delete(REPLAY_ID); // removeOnComplete

    expect(await dlq.replay('42', target as never)).toBe(REPLAY_ID);
    expect(add).toHaveBeenCalledTimes(1);
    expect(replays(target)).toEqual([]);
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('si no se pudo encolar, la entrada y el original siguen intactos (caso negativo)', async () => {
    const { dlqQueue, target, dlq } = await setup();
    jest.spyOn(target, 'add').mockRejectedValueOnce(new Error('redis caído'));
    await expect(dlq.replay('42', target as never)).rejects.toThrow('redis');
    expect(target.jobs.has('42')).toBe(true);
    expect(dlqQueue.jobs.get('dl-42')!.data).not.toHaveProperty(
      'replayedJobId',
    );
  });

  it('otro fallo posterior con el mismo id original sí se reencola', () => {
    const entry = { originalJobId: 'alta-1', failedAt: NOW.toISOString() };
    expect(replayJobId(entry)).toBe(replayJobId({ ...entry }));
    expect(
      replayJobId({ ...entry, failedAt: '2026-12-18T06:00:00.000Z' }),
    ).not.toBe(replayJobId(entry));
  });
});

describe('DeadLetterQueue.reconcileOlder (BE-01-FIX-05)', () => {
  const limits = { pageSize: 4, maxJobs: 5 };

  /** `count` fallos, uno por ms; el id más alto es el más reciente. */
  function setup(count: number) {
    const source = new FakeQueue('email');
    for (let i = 1; i <= count; i++) {
      source.seedFailed(String(i), { finishedOn: FINISHED_ON + i });
    }
    const dlqQueue = new FakeQueue('email.dlq');
    return { source, dlqQueue, dlq: dlqFor(dlqQueue) };
  }

  const ids = (queue: FakeQueue) =>
    [...queue.jobs.keys()]
      .map((id) => Number(id.replace('dl-', '')))
      .sort((a, b) => a - b);
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('reconcile solo no llega a los antiguos (caso negativo)', async () => {
    const { source, dlqQueue, dlq } = setup(23);
    for (let i = 0; i < 5; i++) await dlq.reconcile(source as never, limits);
    expect(ids(dlqQueue)).toEqual(range(19, 23));
  });

  it('recorre todos los antiguos por tramos y empieza otra vuelta', async () => {
    const { source, dlqQueue, dlq } = setup(23);
    let cursor: number | null = null;
    const cursors: (number | null)[] = [];
    for (let i = 0; i < 4; i++) {
      const result = await dlq.reconcileOlder(source as never, cursor, limits);
      ({ cursor } = result);
      cursors.push(cursor);
    }
    // 18 antiguos en tramos de 5; los 5 recientes son de `reconcile`.
    expect(cursors).toEqual([
      FINISHED_ON + 14,
      FINISHED_ON + 9,
      FINISHED_ON + 4,
      null,
    ]);
    expect(ids(dlqQueue)).toEqual(range(1, 18));
  });

  it('fallos nuevos, borrados y reprocesados entre tramos no lo descolocan', async () => {
    const { source, dlqQueue, dlq } = setup(60);
    let cursor: number | null = null;
    let next = 60;
    let sweeps = 0;
    do {
      const result = await dlq.reconcileOlder(source as never, cursor, limits);
      ({ cursor } = result);
      sweeps += 1;
      // Entran más fallos que el cupo del tramo y se retiran recientes.
      for (let i = 0; i < 7; i++) {
        next += 1;
        source.seedFailed(String(next), { finishedOn: FINISHED_ON + next });
      }
      for (const gone of [next, next - 1, next - 2]) {
        source.jobs.delete(String(gone));
      }
      // Se retiran ya examinados, incluido el del propio cursor.
      if (cursor !== null) source.jobs.delete(String(cursor - FINISHED_ON));
    } while (cursor !== null);
    expect(sweeps).toBe(11);
    expect(ids(dlqQueue).slice(0, 55)).toEqual(range(1, 55));
  });

  it('no parte un grupo con el mismo finishedOn', async () => {
    const { source, dlqQueue, dlq } = setup(20);
    for (let i = 3; i <= 14; i++) {
      source.jobs.get(String(i))!.finishedOn = FINISHED_ON + 3;
    }
    const first = await dlq.reconcileOlder(source as never, null, limits);
    expect(first.cursor).toBe(FINISHED_ON + 3);
    expect(ids(dlqQueue)).toEqual(range(3, 15));
    const second = await dlq.reconcileOlder(
      source as never,
      first.cursor,
      limits,
    );
    expect(second.cursor).toBeNull();
    expect(ids(dlqQueue)).toEqual(range(1, 15));
  });

  it('ids sin job (getFailed los omite) no cortan ningún barrido', async () => {
    const { source, dlqQueue, dlq } = setup(23);
    const holes = [22, 12, 11, 10];
    jest.spyOn(source, 'getFailed').mockImplementation((start, end) =>
      Promise.resolve(
        range(1, 23)
          .reverse()
          .slice(start, end + 1)
          .filter((id) => !holes.includes(id))
          .map((id) => source.jobs.get(String(id))!),
      ),
    );
    await dlq.reconcile(source as never, limits);
    let cursor: number | null = null;
    let sweeps = 0;
    do {
      ({ cursor } = await dlq.reconcileOlder(source as never, cursor, limits));
      sweeps += 1;
    } while (cursor !== null && sweeps < 10);
    expect(cursor).toBeNull();
    expect(ids(dlqQueue)).toEqual(
      range(1, 23).filter((id) => !holes.includes(id)),
    );
  });

  it('sin antiguos solo lee el total y descarta el cursor', async () => {
    const { source, dlq } = setup(5);
    const getFailed = jest.spyOn(source, 'getFailed');
    const result = await dlq.reconcileOlder(source as never, 1, limits);
    expect(result).toEqual({
      cursor: null,
      report: { scanned: 0, moved: 0, duplicate: 0, skipped: 0, errors: 0 },
    });
    expect(getFailed).not.toHaveBeenCalled();
  });

  it('DLQ de otra cola → rechaza (caso negativo)', async () => {
    const { source } = setup(9);
    await expect(
      dlqFor(new FakeQueue('reports.dlq')).reconcileOlder(
        source as never,
        null,
        limits,
      ),
    ).rejects.toThrow('no corresponde');
  });
});

describe('DeadLetterQueue.reconcile (BE-01-FIX-03)', () => {
  const SECRET = 'clave-sintetica-conc';
  const envelope = (requestId: string) =>
    wrapJobData({ to: 'persona@example.test' }, { requestId, tenantId: null });

  function setup() {
    const source = new FakeQueue('email');
    const dlqQueue = new FakeQueue('email.dlq');
    return { source, dlqQueue, dlq: dlqFor(dlqQueue) };
  }

  it('mueve los failed sin dl-<id> y deja los que ya están (idempotente)', async () => {
    const { source, dlqQueue, dlq } = setup();
    // Caída entre moveToFailed y el alta: solo está en failed.
    source.seedFailed('1', {
      data: envelope('req-sint-c1'),
      failedReason: `smtp://buzon-sint:${SECRET}@smtp.example.test rechazó`,
    });
    // Stalled por encima de maxStalledCount sin evento: failed con 1 intento.
    source.seedFailed('2', {
      attemptsMade: 1,
      finishedOn: undefined,
      failedReason: 'job stalled more than allowable limit',
    });
    // Ya conciliado por el listener.
    source.seedFailed('3');
    await dlq.moveToDeadLetter(job({ id: '3' }), new Error('caído'));
    const add = jest.spyOn(dlqQueue, 'add');

    const report = await dlq.reconcile(source as never, { now: NOW });

    expect(report).toEqual({
      scanned: 3,
      moved: 2,
      duplicate: 1,
      skipped: 0,
      errors: 0,
    });
    expect(add).toHaveBeenCalledTimes(2);
    const first = dlqQueue.jobs.get('dl-1')!.data as DeadLetterPayload;
    expect(first).toMatchObject({
      originalQueue: 'email',
      originalJobId: '1',
      requestId: 'req-sint-c1',
      failedReason: 'smtp://***@smtp.example.test rechazó',
      failedAt: '2026-12-17T06:00:00.000Z',
    });
    expect(JSON.stringify(first)).not.toContain(SECRET);
    expect(dlqQueue.jobs.get('dl-2')!.data).toMatchObject({
      attemptsMade: 1,
      failedReason: 'job stalled more than allowable limit',
    });

    // Segundo barrido: nada nuevo, ningún add.
    expect(await dlq.reconcile(source as never)).toMatchObject({
      moved: 0,
      duplicate: 3,
    });
    expect(add).toHaveBeenCalledTimes(2);
  });

  it('paginado y acotado por maxJobs', async () => {
    const { source, dlq } = setup();
    for (let i = 1; i <= 25; i++) source.seedFailed(String(i));
    const getFailed = jest.spyOn(source, 'getFailed');

    const report = await dlq.reconcile(source as never, {
      pageSize: 10,
      maxJobs: 15,
    });

    expect(getFailed.mock.calls).toEqual([
      [0, 9],
      [10, 14],
    ]);
    expect(report).toMatchObject({ scanned: 15, moved: 15 });
  });

  it('se detiene en la primera página incompleta', async () => {
    const { source, dlq } = setup();
    for (let i = 1; i <= 3; i++) source.seedFailed(String(i));
    const getFailed = jest.spyOn(source, 'getFailed');
    expect(await dlq.reconcile(source as never, { pageSize: 2 })).toMatchObject(
      { scanned: 3, moved: 3 },
    );
    expect(getFailed).toHaveBeenCalledTimes(2);
  });

  it('límites inválidos se normalizan', async () => {
    const { source, dlq } = setup();
    for (let i = 1; i <= 3; i++) source.seedFailed(String(i));
    const getFailed = jest.spyOn(source, 'getFailed');
    await dlq.reconcile(source as never, { pageSize: 0, maxJobs: Number.NaN });
    expect(getFailed.mock.calls.slice(0, 2)).toEqual([
      [0, 0],
      [1, 1],
    ]);
    getFailed.mockClear();
    await dlq.reconcile(source as never, { pageSize: 1e9, maxJobs: 1e9 });
    expect(getFailed).toHaveBeenCalledWith(0, 999);
  });

  it('huecos, jobs sin id y jobs de otra cola se omiten', async () => {
    const { source, dlqQueue, dlq } = setup();
    jest
      .spyOn(source, 'getFailed')
      .mockResolvedValueOnce([
        undefined as never,
        { ...source.seedFailed('9'), queueName: 'reports' },
        { ...source.seedFailed('8'), id: undefined as never },
      ]);
    expect(await dlq.reconcile(source as never)).toMatchObject({
      scanned: 3,
      skipped: 3,
      moved: 0,
    });
    expect(dlqQueue.jobs.size).toBe(0);
  });

  it('un error al escribir no corta el barrido; el siguiente lo recupera', async () => {
    const { source, dlqQueue, dlq } = setup();
    source.seedFailed('1');
    source.seedFailed('2');
    jest.spyOn(dlqQueue, 'add').mockRejectedValueOnce(new Error('redis caído'));

    expect(await dlq.reconcile(source as never)).toMatchObject({
      moved: 1,
      errors: 1,
    });
    expect(await dlq.reconcile(source as never)).toMatchObject({
      moved: 1,
      duplicate: 1,
      errors: 0,
    });
    expect(dlqQueue.jobs.size).toBe(2);
  });

  it('failedReason ausente → motivo vacío', async () => {
    const { source, dlqQueue, dlq } = setup();
    source.seedFailed('1', { failedReason: undefined });
    await dlq.reconcile(source as never);
    expect(dlqQueue.jobs.get('dl-1')!.data).toMatchObject({
      failedReason: '',
      errorName: 'Error',
    });
  });

  it.each<[string, string, unknown, string]>([
    [
      'UnrecoverableError',
      'plantilla ausente',
      [new UnrecoverableError('plantilla ausente').stack],
      'UnrecoverableError',
    ],
    [
      'última traza, no la primera',
      'final',
      ['RangeError: inicial\n    at x', 'TypeError: final\n    at y'],
      'TypeError',
    ],
    [
      'error de Node con código',
      'URL inválida',
      ['TypeError [ERR_INVALID_URL]: URL inválida\n    at x'],
      'TypeError',
    ],
    [
      'nombre propio sin sufijo Error, seguido del motivo',
      'sin saldo',
      ['SaldoInsuficiente: sin saldo\n    at x'],
      'SaldoInsuficiente',
    ],
    // Negativos: nada que no sea claramente el nombre.
    ['sin trazas', 'x', [], 'Error'],
    ['stacktrace que no es una lista', 'x', 'TypeError: x', 'Error'],
    ['traza no textual', 'x', [null], 'Error'],
    ['traza sin cabecera', 'x', ['    at f (a.ts:1:1)'], 'Error'],
    ['texto que no es un nombre', 'x', [`${SECRET}: otra cosa`], 'Error'],
    ['prefijo que no va con el motivo', 'x', ['clave: otra cosa'], 'Error'],
  ])(
    'errorName real: %s',
    async (_caso, failedReason, stacktrace, expected) => {
      const { source, dlqQueue, dlq } = setup();
      source.seedFailed('1', {
        failedReason,
        stacktrace: stacktrace as string[],
      });
      await dlq.reconcile(source as never);
      const stored = dlqQueue.jobs.get('dl-1')!.data as DeadLetterPayload;
      expect(stored).toMatchObject({ errorName: expected, failedReason });
      expect(JSON.stringify(stored)).not.toContain(SECRET);
      expect(JSON.stringify(stored)).not.toContain(' at ');
    },
  );

  it('DLQ de otra cola → rechaza sin leer failed (caso negativo)', async () => {
    const source = new FakeQueue('email');
    source.seedFailed('1');
    const getFailed = jest.spyOn(source, 'getFailed');
    await expect(
      dlqFor(new FakeQueue('reports.dlq')).reconcile(source as never),
    ).rejects.toThrow('no corresponde');
    expect(getFailed).not.toHaveBeenCalled();
  });
});

describe('DeadLetterQueue con sanitizeData (BE-07-002)', () => {
  const CLEAN = { limpio: true };
  // Como el contrato: el mismo objeto si no hay nada que quitar.
  const sanitizeData = (data: unknown) =>
    (data as { limpio?: boolean }).limpio ? data : CLEAN;

  it('guarda los datos saneados al mover y al conciliar; mover no toca el job', async () => {
    const queue = new FakeQueue('email.dlq');
    const dlq = new DeadLetterQueue(queue as never, { sanitizeData });
    const failed = job();
    await dlq.moveToDeadLetter(failed as never, new Error('x'), { now: NOW });

    const source = new FakeQueue('email');
    source.seedFailed('43');
    await dlq.reconcile(source as never);

    const stored = await dlq.list();
    expect(stored.map((entry) => entry.originalJobId)).toEqual(['42', '43']);
    for (const entry of stored) expect(entry.data).toEqual({ limpio: true });
    expect(failed.data).toEqual({ to: 'persona@example.test' });
  });

  it.each([
    ['sin entrada en la DLQ', false, { moved: 1, duplicate: 0, errors: 0 }],
    ['ya en la DLQ', true, { moved: 0, duplicate: 1, errors: 0 }],
  ])(
    'la conciliación limpia el job original (%s), una sola vez',
    async (_name, inDlq, expected) => {
      const queue = new FakeQueue('email.dlq');
      const dlq = new DeadLetterQueue(queue as never, { sanitizeData });
      const source = new FakeQueue('email');
      const original = source.seedFailed('43');
      if (inDlq) await queue.add('x', CLEAN, { jobId: 'dl-43' });
      const updateData = jest.spyOn(original, 'updateData');

      expect(await dlq.reconcile(source as never)).toMatchObject(expected);
      expect(original.data).toEqual(CLEAN);
      await dlq.reconcile(source as never);
      expect(updateData).toHaveBeenCalledTimes(1);
    },
  );

  it('limpia el original aunque falle la DLQ; si falla la limpieza, cuenta el error y sigue', async () => {
    const queue = new FakeQueue('email.dlq');
    const dlq = new DeadLetterQueue(queue as never, { sanitizeData });
    const source = new FakeQueue('email');
    const first = source.seedFailed('1');
    const second = source.seedFailed('2');
    jest.spyOn(queue, 'add').mockRejectedValueOnce(new Error('caído'));
    jest.spyOn(first, 'updateData').mockRejectedValueOnce(new Error('caído'));

    // Primero el más reciente: '2' falla en la DLQ y '1' al limpiar.
    expect(await dlq.reconcile(source as never)).toMatchObject({
      scanned: 2,
      moved: 1,
      errors: 2,
    });
    expect(second.data).toEqual(CLEAN);
    expect(await dlq.reconcile(source as never)).toMatchObject({ errors: 0 });
    expect(first.data).toEqual(CLEAN);
  });

  it('sin sanitizeData no toca el original (caso negativo)', async () => {
    const source = new FakeQueue('email');
    const original = source.seedFailed('43');
    const updateData = jest.spyOn(original, 'updateData');
    await dlqFor(new FakeQueue('email.dlq')).reconcile(source as never);
    expect(updateData).not.toHaveBeenCalled();
  });
});

describe('DeadLetterQueue con retentionMs (BE-07-004-FIX)', () => {
  const RETENTION_MS = 86_400_000;
  let clock: jest.SpyInstance;
  beforeEach(() => {
    clock = jest.spyOn(Date, 'now').mockReturnValue(FINISHED_ON);
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(retentionMs?: number) {
    const source = new FakeQueue('email');
    const queue = new FakeQueue('email.dlq');
    return {
      source,
      queue,
      dlq: new DeadLetterQueue(queue as never, { retentionMs }),
    };
  }

  it('purga cada entrada al cumplir el plazo desde su fallo, no desde la copia', async () => {
    const { source, queue, dlq } = setup(RETENTION_MS);
    source.seedFailed('1');
    source.seedFailed('2', { finishedOn: FINISHED_ON + 10 });
    // La conciliación los copia medio día después de fallar.
    clock.mockReturnValue(FINISHED_ON + RETENTION_MS / 2);
    expect(await dlq.reconcile(source as never)).toMatchObject({ moved: 2 });

    clock.mockReturnValue(FINISHED_ON + RETENTION_MS - 1);
    expect(await dlq.purgeExpired()).toBe(0);
    clock.mockReturnValue(FINISHED_ON + RETENTION_MS);
    expect(await dlq.purgeExpired()).toBe(1);
    expect([...queue.jobs.keys()]).toEqual(['dl-2']);
  });

  it('un fallo vencido no vuelve a la DLQ y su job se quita de la cola', async () => {
    const { source, queue, dlq } = setup(RETENTION_MS);
    source.seedFailed('1');
    source.seedFailed('2', { finishedOn: FINISHED_ON + 1 });
    clock.mockReturnValue(FINISHED_ON + RETENTION_MS);
    expect(await dlq.reconcile(source as never)).toMatchObject({
      scanned: 2,
      moved: 1,
      skipped: 1,
      errors: 0,
    });
    expect([...queue.jobs.keys()]).toEqual(['dl-2']);
    expect([...source.jobs.keys()]).toEqual(['2']);
  });

  it('vencido: no quita un job que ya no está en failed; si no puede, cuenta el error', async () => {
    const { source, dlq } = setup(RETENTION_MS);
    const alive = source.seedFailed('1');
    alive.isFailed = () => Promise.resolve(false);
    source.seedFailed('2').remove = () => Promise.reject(new Error('caído'));
    clock.mockReturnValue(FINISHED_ON + RETENTION_MS);
    expect(await dlq.reconcile(source as never)).toMatchObject({
      moved: 0,
      skipped: 1,
      errors: 1,
    });
    expect(source.jobs.has('1')).toBe(true);
  });

  it('sin la opción nada caduca, y la entrada no lleva fecha propia (caso negativo)', async () => {
    const { source, queue, dlq } = setup();
    source.seedFailed('1');
    const add = jest.spyOn(queue, 'add');
    const clean = jest.spyOn(queue, 'clean');
    clock.mockReturnValue(FINISHED_ON + 1_000 * RETENTION_MS);
    expect(await dlq.reconcile(source as never)).toMatchObject({ moved: 1 });
    expect(await dlq.purgeExpired()).toBe(0);
    expect(add.mock.calls[0][2]).not.toHaveProperty('timestamp');
    expect(clean).not.toHaveBeenCalled();
    expect(source.jobs.size).toBe(1);
  });

  it.each([0, -1, 1.5, NaN, Infinity])('rechaza retentionMs %p', (value) => {
    expect(() => setup(value)).toThrow('entero positivo');
  });
});
