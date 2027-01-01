import { Logger } from '@nestjs/common';
import { RequestContext, isValidRequestId } from '@app/common';
import type { Job } from 'bullmq';
import {
  JOB_ENVELOPE_VERSION,
  JobProducer,
  captureJobContext,
  contextOfJob,
  generatedRequestId,
  isJobEnvelope,
  restoreJobContext,
  runInJobContext,
  wrapJobData,
} from './job-context';
import type { JobEnvelope } from './job-context';

function fakeLogger() {
  return { log: jest.fn(), warn: jest.fn() };
}

const GENERATED = 'gen-0001';
const generateId = () => GENERATED;

describe('captureJobContext (al encolar)', () => {
  it('toma el requestId del request en curso; tenantId nulo por defecto', () => {
    const logger = fakeLogger();
    const ctx = RequestContext.run({ requestId: 'req-abc' }, () =>
      captureJobContext({ logger, generateId }),
    );
    expect(ctx).toEqual({ requestId: 'req-abc', tenantId: null });
    expect(logger.log).not.toHaveBeenCalled();
  });

  it('conserva el tenantId del contexto de servidor si es válido', () => {
    const ctx = RequestContext.run({ requestId: 'r1', tenantId: 'tn-1' }, () =>
      captureJobContext({ logger: fakeLogger(), generateId }),
    );
    expect(ctx).toEqual({ requestId: 'r1', tenantId: 'tn-1' });
  });

  it('sin contexto genera un requestId nuevo y lo registra con ese id', () => {
    const logger = fakeLogger();
    let loggedWithId: string | undefined;
    logger.log.mockImplementation(() => {
      loggedWithId = RequestContext.requestId();
    });
    const ctx = captureJobContext({ logger, generateId });
    expect(ctx).toEqual({ requestId: GENERATED, tenantId: null });
    expect(logger.log).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'missing' }),
    );
    expect(loggedWithId).toBe(GENERATED);
  });

  it('con requestId de contexto inválido genera otro y no registra el valor', () => {
    const logger = fakeLogger();
    const ctx = RequestContext.run({ requestId: 'mal id<script>' }, () =>
      captureJobContext({ logger, generateId }),
    );
    expect(ctx.requestId).toBe(GENERATED);
    expect(logger.log).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'invalid' }),
    );
    expect(JSON.stringify(logger.log.mock.calls)).not.toContain('script');
  });

  it('usa randomUUID si no se inyecta generador', () => {
    const ctx = captureJobContext({ logger: fakeLogger() });
    expect(ctx.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('sobre del job', () => {
  it('separa metadatos y payload de negocio', () => {
    const env = wrapJobData(
      { to: 'x@example.test', requestId: 'dato-usuario' },
      { requestId: 'r1', tenantId: null },
    );
    expect(env).toEqual({
      v: JOB_ENVELOPE_VERSION,
      meta: { requestId: 'r1', tenantId: null },
      payload: { to: 'x@example.test', requestId: 'dato-usuario' },
    });
    expect(isJobEnvelope(env)).toBe(true);
  });

  it.each([null, 'texto', 1, {}, { v: 2, meta: {}, payload: 1 }, { v: 1 }])(
    'no reconoce %p como sobre',
    (data) => {
      expect(isJobEnvelope(data)).toBe(false);
    },
  );
});

describe('restoreJobContext (en el Worker)', () => {
  it('restaura requestId y tenantId válidos', () => {
    const env = wrapJobData({ a: 1 }, { requestId: 'r-9', tenantId: 't-1' });
    expect(restoreJobContext(env, generateId)).toEqual({
      context: { requestId: 'r-9', tenantId: 't-1' },
      payload: { a: 1 },
    });
  });

  it('job sin sobre: requestId nuevo; nunca usa un requestId del payload', () => {
    const restored = restoreJobContext(
      { requestId: 'del-usuario', tenantId: 'del-usuario' },
      generateId,
    );
    expect(restored.context).toEqual({ requestId: GENERATED, tenantId: null });
    expect(restored.issue).toBe('missing');
    expect(restored.payload).toEqual({
      requestId: 'del-usuario',
      tenantId: 'del-usuario',
    });
  });

  it.each([
    ['ausente', undefined, 'missing'],
    ['vacío', '', 'missing'],
    ['con espacios', 'a b', 'invalid'],
    ['demasiado largo', 'x'.repeat(129), 'invalid'],
    ['no string', 42, 'invalid'],
    ['con salto de línea', 'a\n{"level":"fatal"}', 'invalid'],
  ])('requestId %s → se genera uno nuevo (%#)', (_label, requestId, issue) => {
    const data = { v: 1, meta: { requestId, tenantId: null }, payload: 'p' };
    const restored = restoreJobContext(data, generateId);
    expect(restored.context.requestId).toBe(GENERATED);
    expect(restored.issue).toBe(issue);
    expect(restored.payload).toBe('p');
  });

  it('tenantId con formato no seguro se descarta (null)', () => {
    const data = {
      v: 1,
      meta: { requestId: 'r1', tenantId: 'x"; DROP' },
      payload: null,
    };
    expect(restoreJobContext(data, generateId).context).toEqual({
      requestId: 'r1',
      tenantId: null,
    });
  });
});

describe('runInJobContext', () => {
  const job = (data: unknown) => ({
    id: '7',
    name: 'send',
    queueName: 'email',
    data,
  });

  it('ejecuta el handler dentro del contexto restaurado', () => {
    const logger = fakeLogger();
    const seen = runInJobContext(
      job(wrapJobData('p', { requestId: 'r-77', tenantId: null })),
      (payload, ctx) => ({
        payload,
        ctx,
        store: RequestContext.current(),
      }),
      { logger, generateId },
    );
    expect(seen).toEqual({
      payload: 'p',
      ctx: { requestId: 'r-77', tenantId: null },
      store: { requestId: 'r-77', tenantId: null },
    });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(RequestContext.current()).toBeUndefined();
  });

  it('job sin requestId: genera uno, lo registra (warn) con ese id', () => {
    const logger = fakeLogger();
    let loggedWithId: string | undefined;
    logger.warn.mockImplementation(() => {
      loggedWithId = RequestContext.requestId();
    });
    const ctx = runInJobContext(job({ x: 1 }), (_p, c) => c, {
      logger,
      generateId,
    });
    expect(ctx.requestId).toBe(GENERATED);
    expect(logger.warn).toHaveBeenCalledWith({
      msg: 'Job sin requestId válido; se generó uno nuevo',
      reason: 'missing',
      queue: 'email',
      jobId: '7',
      jobName: 'send',
    });
    expect(loggedWithId).toBe(GENERATED);
  });

  it('sin dependencias: avisa en el log con el id derivado del job', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockReturnValue();
    const unsafe = job({ x: 1 });
    const { requestId } = runInJobContext(unsafe, (_p, ctx) => ctx);
    expect(requestId).toBe(generatedRequestId(unsafe));
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('requestId generado de un job', () => {
  const job = {
    id: '7',
    name: 'send',
    queueName: 'email',
    timestamp: 1_767_225_600_000,
    data: { to: 'x@example.test' } as unknown,
  };
  const withMeta = (requestId: unknown) => ({
    v: 1,
    meta: { requestId, tenantId: 'tenant-1' },
    payload: 'p',
  });

  it('es un UUID válido para §4 y siempre el mismo', () => {
    const id = generatedRequestId(job);
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(isValidRequestId(id)).toBe(true);
    expect(generatedRequestId({ ...job })).toBe(id);
  });

  it.each<[string, Partial<Job>]>([
    ['cola', { queueName: 'reports' }],
    ['id', { id: '8' }],
    // Un job borrado y vuelto a crear con el mismo id es otro.
    ['fecha de alta', { timestamp: 1_767_225_600_001 }],
  ])('cambia con otra %s', (_name, change) => {
    expect(generatedRequestId({ ...job, ...change })).not.toBe(
      generatedRequestId(job),
    );
  });

  it('sin id de job es aleatorio', () => {
    const anonymous = { ...job, id: undefined };
    expect(generatedRequestId(anonymous)).not.toBe(
      generatedRequestId(anonymous),
    );
  });

  it.each([undefined, 'con espacios', 'x'.repeat(129)])(
    'con meta.requestId %p, todos los intentos comparten uno nuevo',
    (requestId) => {
      const attempt = () =>
        runInJobContext(
          { ...job, data: withMeta(requestId) },
          () => RequestContext.requestId(),
          { logger: fakeLogger() },
        );
      expect(attempt()).toBe(generatedRequestId(job));
      expect(attempt()).toBe(generatedRequestId(job));
      expect(contextOfJob({ ...job, data: withMeta(requestId) })).toEqual({
        requestId: generatedRequestId(job),
        tenantId: 'tenant-1',
      });
    },
  );

  it('uno válido del sobre prevalece', () => {
    expect(contextOfJob({ ...job, data: withMeta('req-1') })).toEqual({
      requestId: 'req-1',
      tenantId: 'tenant-1',
    });
  });
});

describe('JobProducer', () => {
  it('encola el sobre con el contexto del request actual', async () => {
    const add = jest.fn().mockResolvedValue({ id: '1' });
    const producer = new JobProducer<{ to: string }>(
      { add, name: 'email' },
      { logger: fakeLogger(), generateId },
    );
    await RequestContext.run({ requestId: 'req-prod' }, () =>
      producer.enqueue('send', { to: 'a@example.test' }, { delay: 10 }),
    );
    const [name, data, opts] = add.mock.calls[0] as [
      string,
      JobEnvelope,
      unknown,
    ];
    expect(name).toBe('send');
    expect(data).toEqual({
      v: 1,
      meta: { requestId: 'req-prod', tenantId: null },
      payload: { to: 'a@example.test' },
    });
    expect(opts).toEqual({ delay: 10 });
  });

  it('sin request en curso encola con un requestId generado', async () => {
    const add = jest.fn().mockResolvedValue({ id: '2' });
    const logger = fakeLogger();
    await new JobProducer(
      { add, name: 'email' },
      {
        logger,
        generateId,
      },
    ).enqueue('send', 1);
    const data = (add.mock.calls[0] as unknown[])[1] as JobEnvelope;
    expect(data.meta.requestId).toBe(GENERATED);
    expect(logger.log).toHaveBeenCalledTimes(1);
  });
});
