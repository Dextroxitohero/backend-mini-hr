import { Logger } from '@nestjs/common';
import { JsonLogger, RequestContext } from '@app/common';
import { ContextualProcessor, JobProducer } from '@app/queue';
import type { JobEnvelope } from '@app/queue';
import type { Job } from 'bullmq';

/**
 * Extremo a extremo sin Redis: un request (Gateway/API) encola con
 * `JobProducer`; el Worker procesa con `ContextualProcessor` y sus logs JSON
 * (el mismo `JsonLogger` que usa `main.ts`) llevan el requestId restaurado.
 */
class SendWelcomeProcessor extends ContextualProcessor<
  { to: string; fail?: boolean },
  void
> {
  protected handle(payload: { to: string; fail?: boolean }): Promise<void> {
    this.logger.log({ msg: 'Enviando bienvenida' });
    if (payload.fail) return Promise.reject(new Error('SMTP no disponible'));
    return Promise.resolve();
  }
}

function asJob(data: unknown): Job {
  return {
    id: '42',
    name: 'send-welcome',
    queueName: 'email',
    data,
    attemptsMade: 0,
    opts: { attempts: 5 },
  } as unknown as Job;
}

describe('Worker: contexto de correlación en logs JSON', () => {
  let lines: string[];

  beforeEach(() => {
    lines = [];
    Logger.overrideLogger(
      new JsonLogger({
        service: 'worker',
        levels: ['log', 'warn', 'error'],
        write: (line) => lines.push(line),
        now: () => new Date(Date.UTC(2026, 11, 20, 12, 0, 0)),
      }),
    );
  });

  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  const parsed = () =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>);

  async function enqueueFromRequest(
    requestId: string,
    payload: { to: string; fail?: boolean },
  ): Promise<unknown> {
    const add = jest.fn().mockResolvedValue({ id: '42' });
    const producer = new JobProducer({ add, name: 'email' });
    await RequestContext.run({ requestId }, () =>
      producer.enqueue('send-welcome', payload),
    );
    return (add.mock.calls[0] as unknown[])[1];
  }

  it('el log del job lleva el requestId del request que lo encoló', async () => {
    const data = await enqueueFromRequest('req-from-gateway-1', {
      to: 'persona@example.test',
    });
    await new SendWelcomeProcessor().process(asJob(data));

    // Línea real emitida: se imprime para evidencia en el reporte.
    process.stdout.write(`[evidencia] ${lines[0]}\n`);
    expect(parsed()).toEqual([
      {
        time: '2026-12-20T12:00:00.000Z',
        level: 'info',
        service: 'worker',
        context: 'SendWelcomeProcessor',
        requestId: 'req-from-gateway-1',
        tenantId: null,
        msg: 'Enviando bienvenida',
      },
    ]);
  });

  it('también en el log de error', async () => {
    const data = await enqueueFromRequest('req-err-2', {
      to: 'persona@example.test',
      fail: true,
    });
    await expect(
      new SendWelcomeProcessor().process(asJob(data)),
    ).rejects.toThrow('SMTP');
    const error = parsed().find((e) => e.level === 'error');
    process.stdout.write(`[evidencia] ${JSON.stringify(error)}\n`);
    expect(error).toMatchObject({
      requestId: 'req-err-2',
      tenantId: null,
      msg: 'Job fallido',
      failedReason: 'SMTP no disponible',
    });
    expect(error).not.toHaveProperty('stack');
  });

  it('job sin requestId: se genera uno nuevo y se registra en JSON', async () => {
    const legacy = { to: 'x@example.test', requestId: 'inyectado-por-usuario' };
    await new SendWelcomeProcessor().process(asJob(legacy));
    const [warn, info] = parsed();
    process.stdout.write(`[evidencia] ${lines[0]}\n`);
    expect(warn).toMatchObject({
      level: 'warn',
      context: 'SendWelcomeProcessor',
      reason: 'missing',
      queue: 'email',
      jobId: '42',
      tenantId: null,
    });
    expect(warn.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(info.requestId).toBe(warn.requestId);
    expect(JSON.stringify(parsed())).not.toContain('inyectado-por-usuario');
  });

  it('tenantId del cliente en el payload se ignora (solo cuenta el contexto)', async () => {
    const data = (await enqueueFromRequest('req-t-3', {
      to: 'a@example.test',
      tenantId: 'tenant-ajeno',
    } as never)) as JobEnvelope;
    expect(data.meta.tenantId).toBeNull();
    await new SendWelcomeProcessor().process(asJob(data));
    expect(parsed()[0]).toMatchObject({ requestId: 'req-t-3', tenantId: null });
  });
});
