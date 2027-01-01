import { Logger } from '@nestjs/common';
import { AuditSink, LogAuditSink } from '@app/audit';
import type { NewAuditEvent } from '@app/audit';
import { JsonLogger, RequestContext } from '@app/common';
import {
  DeadLetterProcessor,
  DeadLetterQueue,
  JobProducer,
  generatedRequestId,
} from '@app/queue';
import type { DeadLetterPayload, FailedEventOutcome } from '@app/queue';
import type { Job } from 'bullmq';
import { recordSystemAudit } from './record-system-audit';

/**
 * API → job → Worker → auditoría, sin Redis. Hoy ningún processor audita: el
 * emisor es de prueba. Todos los valores son sintéticos.
 */
const TENANT = 'tenant-1';
const INVALID = 'no válido"}';
const UUID = /^[0-9a-f-]{36}$/;

class MemorySink extends AuditSink {
  readonly events: NewAuditEvent[] = [];
  record(event: NewAuditEvent): Promise<void> {
    this.events.push(event);
    return Promise.resolve();
  }
}

/** Audita al terminar y, si falla, también en cada evento `failed`. */
class AuditingProcessor extends DeadLetterProcessor<{ fail?: boolean }, void> {
  constructor(
    dlq: DeadLetterQueue,
    private readonly audit: AuditSink,
  ) {
    super(dlq);
  }

  private record(reason?: string): void {
    recordSystemAudit(
      this.audit,
      {
        action: 'notification-message.retry',
        resourceType: 'notification-message',
        resourceId: 'mensaje-1',
        tenantId: TENANT,
      },
      reason,
    );
  }

  protected handle(payload: { fail?: boolean }): Promise<void> {
    if (payload.fail) return Promise.reject(new Error('caído'));
    this.record();
    return Promise.resolve();
  }

  protected override afterFailed(outcome: FailedEventOutcome): void {
    this.record(outcome === 'moved' ? 'job_failed' : 'attempt_failed');
  }
}

describe('recordSystemAudit: eventos emitidos desde un job', () => {
  let lines: string[];
  let entries: Map<string, DeadLetterPayload>;
  let sink: MemorySink;

  beforeEach(() => {
    lines = [];
    entries = new Map();
    sink = new MemorySink();
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
      }),
    );
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  const processorWith = (audit: AuditSink) =>
    new AuditingProcessor(
      new DeadLetterQueue({
        name: 'email.dlq',
        add: (
          _name: string,
          data: DeadLetterPayload,
          opts: { jobId: string },
        ) => Promise.resolve(void entries.set(opts.jobId, data)),
        getJob: (id: string) => Promise.resolve(entries.get(id)),
      } as never),
      audit,
    );

  /** Lo que la API deja en la cola durante una petición. */
  async function enqueue(
    payload: { fail?: boolean },
    requestId?: string,
  ): Promise<unknown> {
    const add = jest.fn().mockResolvedValue({ id: '42' });
    const producer = new JobProducer({ add, name: 'email' });
    const run = () => producer.enqueue('send', payload);
    await (requestId === undefined
      ? run()
      : RequestContext.run({ requestId, tenantId: TENANT }, run));
    return (add.mock.calls[0] as unknown[])[1];
  }

  const asJob = (data: unknown, attemptsMade = 0, finishedOn?: number) =>
    ({
      id: '42',
      name: 'send',
      queueName: 'email',
      timestamp: 1_767_225_600_000,
      data,
      attemptsMade,
      finishedOn,
      opts: { attempts: 2 },
    }) as unknown as Job;

  /** Dos intentos fallidos, con el evento `failed` que BullMQ emite tras cada uno. */
  async function failTwice(data: unknown): Promise<void> {
    const processor = processorWith(sink);
    for (const made of [1, 2]) {
      await expect(processor.process(asJob(data, made - 1))).rejects.toThrow();
      await processor.onFailed(
        asJob(data, made, made === 2 ? Date.now() : undefined),
        new Error('caído'),
      );
    }
  }

  const loggedIds = () =>
    new Set(
      lines.map(
        (line) => (JSON.parse(line) as { requestId: string }).requestId,
      ),
    );

  it('lleva el requestId de la petición y el actor system', async () => {
    const data = await enqueue({}, 'req-http-1');
    await processorWith(sink).process(asJob(data));
    expect(sink.events).toEqual([
      {
        actor: { type: 'system', id: null },
        action: 'notification-message.retry',
        resourceType: 'notification-message',
        resourceId: 'mensaje-1',
        tenantId: TENANT,
        requestId: 'req-http-1',
        outcome: 'succeeded',
      },
    ]);
  });

  it('no admite otro actor, aunque llegue sin tipar', () => {
    const forged = {
      actor: { type: 'user', id: 'usuario-1' },
      action: 'role.update',
      resourceType: 'role',
      resourceId: null,
      tenantId: TENANT,
    } as const;
    recordSystemAudit(sink, forged);
    expect(sink.events[0].actor).toEqual({ type: 'system', id: null });
  });

  it('con LogAuditSink, la línea de auditoría se correlaciona', async () => {
    const data = await enqueue({}, 'req-http-2');
    await processorWith(new LogAuditSink()).process(asJob(data));
    expect(JSON.parse(lines[0])).toMatchObject({
      service: 'worker',
      context: 'Audit',
      msg: 'audit event',
      requestId: 'req-http-2',
      actorType: 'system',
      actorId: null,
    });
  });

  it('reintentos, eventos, logs y DLQ comparten el requestId', async () => {
    await failTwice(await enqueue({ fail: true }, 'req-http-3'));
    expect(
      sink.events.map(({ requestId, reason }) => [requestId, reason]),
    ).toEqual([
      ['req-http-3', 'attempt_failed'],
      ['req-http-3', 'job_failed'],
    ]);
    expect(entries.get('dl-42')!.requestId).toBe('req-http-3');
    expect(loggedIds()).toEqual(new Set(['req-http-3']));
  });

  it('encolado sin contexto: el que generó el productor llega al evento', async () => {
    const data = (await enqueue({})) as { meta: { requestId: string } };
    expect(data.meta.requestId).toMatch(UUID);
    await processorWith(sink).process(asJob(data));
    expect(sink.events[0].requestId).toBe(data.meta.requestId);
  });

  it.each([
    ['ausente', undefined],
    ['inválido', INVALID],
  ])(
    'requestId %s en el job: uno nuevo, el mismo en todos sus intentos',
    async (_name, requestId) => {
      const data = {
        v: 1,
        meta: { requestId, tenantId: TENANT },
        payload: { fail: true },
      };
      await failTwice(data);
      const expected = generatedRequestId(asJob(data));
      expect(expected).toMatch(UUID);
      expect(sink.events.map((event) => event.requestId)).toEqual([
        expected,
        expected,
      ]);
      expect(entries.get('dl-42')!.requestId).toBe(expected);
      expect(loggedIds()).toEqual(new Set([expected]));
      expect(lines.join()).not.toContain('no válido');
    },
  );
});
