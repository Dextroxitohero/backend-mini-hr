import { Logger } from '@nestjs/common';
import { RequestContext } from '@app/common';
import type { Job } from 'bullmq';
import {
  ContextualProcessor,
  sanitizeErrorMessage,
} from './contextual-processor';
import { MAX_FAILED_REASON_LENGTH } from './dead-letter';
import { wrapJobData } from './job-context';
import type { JobContext } from './job-context';

class EchoProcessor extends ContextualProcessor<{ fail?: boolean }, string> {
  seen: { ctx: JobContext; storeId?: string }[] = [];

  protected handle(
    payload: { fail?: boolean },
    _job: Job,
    ctx: JobContext,
  ): Promise<string> {
    this.seen.push({ ctx, storeId: RequestContext.requestId() });
    if (payload.fail) return Promise.reject(new Error('caído'));
    return Promise.resolve('ok');
  }
}

function job(data: unknown): Job {
  return {
    id: '5',
    name: 'send',
    queueName: 'email',
    data,
    attemptsMade: 1,
    opts: { attempts: 5 },
  } as unknown as Job;
}

describe('ContextualProcessor', () => {
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it('pasa el payload sin sobre y el contexto restaurado a handle', async () => {
    const p = new EchoProcessor();
    const env = wrapJobData({}, { requestId: 'r-1', tenantId: null });
    await expect(p.process(job(env))).resolves.toBe('ok');
    expect(p.seen).toEqual([
      { ctx: { requestId: 'r-1', tenantId: null }, storeId: 'r-1' },
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('en error registra dentro del contexto, sin stack, y relanza', async () => {
    const p = new EchoProcessor();
    let idAtError: string | undefined;
    errorSpy.mockImplementation(() => {
      idAtError = RequestContext.requestId();
    });
    const env = wrapJobData(
      { fail: true },
      { requestId: 'r-2', tenantId: null },
    );
    await expect(p.process(job(env))).rejects.toThrow('caído');
    expect(idAtError).toBe('r-2');
    const [entry] = errorSpy.mock.calls[0] as [Record<string, unknown>];
    expect(entry).toEqual({
      msg: 'Job fallido',
      queue: 'email',
      jobId: '5',
      jobName: 'send',
      attemptsMade: 1,
      maxAttempts: 5,
      errorName: 'Error',
      failedReason: 'caído',
    });
    expect(JSON.stringify(entry)).not.toContain(' at ');
  });

  it('job sin sobre: genera requestId y lo registra', async () => {
    const p = new EchoProcessor();
    await p.process(job({ requestId: 'del-usuario' }));
    expect(p.seen[0].ctx.requestId).not.toBe('del-usuario');
    expect(p.seen[0].storeId).toBe(p.seen[0].ctx.requestId);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe('sanitizeErrorMessage', () => {
  it('trunca y acepta valores no Error', () => {
    expect(sanitizeErrorMessage('x'.repeat(1000)).failedReason).toHaveLength(
      MAX_FAILED_REASON_LENGTH + 1,
    );
    expect(sanitizeErrorMessage(new TypeError('t'))).toEqual({
      errorName: 'TypeError',
      failedReason: 't',
    });
  });
});
