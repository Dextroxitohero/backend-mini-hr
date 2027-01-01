import { Logger } from '@nestjs/common';
import { AuditSink, LogAuditSink } from '@app/audit';
import type { NewAuditEvent } from '@app/audit';
import { JsonLogger, RequestContext } from '@app/common';
import {
  ContextualProcessor,
  DeadLetterProcessor,
  DeadLetterQueue,
  JobProducer,
  generatedRequestId,
} from '@app/queue';
import type {
  DeadLetterPayload,
  FailedEventOutcome,
  JobContext,
} from '@app/queue';
import type { Job } from 'bullmq';
import { PLATFORM_SCOPE, recordSystemAudit } from './record-system-audit';
import type { SystemAuditScope } from './record-system-audit';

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
        scope: { tenantId: TENANT },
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
      scope: { tenantId: TENANT },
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

  describe('ámbito del evento (M-1)', () => {
    const attempt = {
      action: 'notification-message.retry',
      resourceType: 'notification-message',
      resourceId: 'mensaje-1',
    } as const;

    /** Lo único que se registra de un evento descartado. */
    const expectSkipped = (reason = 'unknown_tenant') => {
      expect(sink.events).toEqual([]);
      expect(
        lines.map((line) => JSON.parse(line) as Record<string, unknown>),
      ).toEqual([
        expect.objectContaining({
          level: 'warn',
          context: 'SystemAudit',
          msg: 'system audit event skipped',
          reason,
        }),
      ]);
    };

    it('plataforma solo si se pide: tenantId null, sin avisos', () => {
      recordSystemAudit(sink, { ...attempt, scope: PLATFORM_SCOPE });
      expect(sink.events).toMatchObject([{ tenantId: null }]);
      expect(sink.events[0]).not.toHaveProperty('scope');
      expect(lines).toEqual([]);
    });

    it('un tenant que se llama platform no es la plataforma', () => {
      recordSystemAudit(sink, { ...attempt, scope: { tenantId: 'platform' } });
      expect(sink.events).toMatchObject([{ tenantId: 'platform' }]);
      expect(lines).toEqual([]);
    });

    it('ningún scope que venga de los datos del job es la plataforma', () => {
      // `job.data` es `any`: compila sin conversión.
      const data = JSON.parse('{"scope":"platform"}') as { scope: never };
      recordSystemAudit(sink, { ...attempt, scope: data.scope });
      expectSkipped();
      // El propio símbolo se pierde al pasar por la cola.
      expect(JSON.stringify({ scope: PLATFORM_SCOPE })).toBe('{}');
      // Ni otro símbolo con el mismo nombre.
      for (const scope of [Symbol('platform'), Symbol.for('platform')]) {
        recordSystemAudit(sink, { ...attempt, scope } as never);
      }
      expect(sink.events).toEqual([]);
    });

    it.each<[string, unknown]>([
      ['ausente', undefined],
      ['null', null],
      ['el texto platform', 'platform'],
      ['un texto con el tenant', TENANT],
      ['tenantId null', { tenantId: null }],
      ['tenantId inválido', { tenantId: 'tenant-1\nfalso' }],
    ])(
      'scope inválido (%s) en un contexto con tenant: no toma el del contexto',
      (_name, scope) => {
        RequestContext.run({ requestId: 'req-1', tenantId: TENANT }, () =>
          recordSystemAudit(sink, { ...attempt, scope } as never),
        );
        expectSkipped();
        // El tenant de la línea es el del contexto, que pone el logger.
        expect(JSON.parse(lines[0])).toMatchObject({
          requestId: 'req-1',
          tenantId: TENANT,
        });
      },
    );

    it.each<[string, unknown, string]>([
      ['undefined', undefined, 'invalid_attempt'],
      ['null', null, 'invalid_attempt'],
      [
        'que falla al leerlo',
        {
          get scope(): never {
            throw new Error('valor privado');
          },
        },
        'invalid_attempt',
      ],
      ['que no es un objeto', 7, 'unknown_tenant'],
    ])('attempt %s: no lanza, solo avisa', (_name, broken, reason) => {
      expect(() => recordSystemAudit(sink, broken as never)).not.toThrow();
      expectSkipped(reason);
      expect(lines.join()).not.toContain('valor privado');
    });

    // Solo tipos: lo comprueba `npm run typecheck`; aquí no se ejecuta.
    it('el tenant de JobContext no compila sin comprobarlo', () => {
      const typed = (context: JobContext): SystemAuditScope[] => {
        const { tenantId } = context;
        return [
          // @ts-expect-error `null` es «desconocido», no «plataforma».
          { tenantId },
          // @ts-expect-error Tampoco omitido.
          {},
          // @ts-expect-error Ni `null` en lugar de `PLATFORM_SCOPE`.
          null,
          // @ts-expect-error Ni el texto: JSON sí puede representarlo.
          'platform',
          // @ts-expect-error Ni el tenant suelto.
          tenantId,
          ...(tenantId === null ? [] : [{ tenantId }]),
        ];
      };
      const untyped = (context: JobContext) =>
        recordSystemAudit(
          sink,
          // @ts-expect-error `tenantId` no sustituye a `scope`.
          { ...attempt, tenantId: context.tenantId },
        );
      expect([typed, untyped]).toHaveLength(2);
    });

    it.each(['tenant malo', undefined, null, 7])(
      'job con tenant %p en el sobre: no genera evento ni falla',
      async (tenantId) => {
        class ContextTenantProcessor extends ContextualProcessor {
          protected handle(
            _payload: unknown,
            _job: Job,
            context: JobContext,
          ): Promise<void> {
            recordSystemAudit(sink, {
              ...attempt,
              scope: { tenantId: context.tenantId as string },
            });
            return Promise.resolve();
          }
        }
        await new ContextTenantProcessor().process(
          asJob({ v: 1, meta: { requestId: 'req-1', tenantId }, payload: {} }),
        );
        expectSkipped();
        expect(JSON.parse(lines[0])).toMatchObject({ requestId: 'req-1' });
        expect(lines.join()).not.toContain('tenant malo');
      },
    );

    it.each<[string, unknown]>([
      ['ausente', undefined],
      ['null', null],
      ['otro texto', 'plataforma'],
      ['sin tenantId', {}],
      ['con tenantId vacío', { tenantId: '' }],
      ['con caracteres de control', { tenantId: 'tenant-1\nfalso' }],
      ['con un objeto', { tenantId: { id: 'tenant-1' } }],
    ])('scope %s sin tipar: no genera evento', (_name, scope) => {
      // Un `tenantId` suelto tampoco se usa en su lugar.
      const untyped = { ...attempt, scope, tenantId: null } as never;
      expect(() => recordSystemAudit(sink, untyped)).not.toThrow();
      expectSkipped();
      expect(lines.join()).not.toContain('falso');
    });

    it('un tenantId suelto no sustituye al del ámbito', () => {
      const untyped = { ...attempt, scope: { tenantId: TENANT } };
      recordSystemAudit(sink, { ...untyped, tenantId: null } as never);
      expect(sink.events).toMatchObject([{ tenantId: TENANT }]);
    });

    it('si el log falla, el job sigue', () => {
      const warn = jest.spyOn(Logger.prototype, 'warn');
      warn.mockImplementation(() => {
        throw new Error('sin log');
      });
      const untyped = { ...attempt, scope: { tenantId: null } } as never;
      expect(() => recordSystemAudit(sink, untyped)).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      warn.mockRestore();
      expect(sink.events).toEqual([]);
    });
  });
});
