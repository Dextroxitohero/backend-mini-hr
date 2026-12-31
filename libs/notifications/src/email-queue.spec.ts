import { RequestContext } from '@app/common';
import { workerConfigSchema } from '@app/config';
import { exponentialRetryDelays, wrapJobData } from '@app/queue';
import type { EmailJobRequest } from './email-job';
import {
  EMAIL_JOB_NAME,
  EMAIL_QUEUE,
  EmailQueueProducer,
  emailJobOptions,
} from './email-queue';

const request: EmailJobRequest = {
  idempotencyKey: 'welcome/3f6c',
  to: 'persona@example.invalid',
  template: 'welcome',
  templateVersion: 1,
  variables: { firstName: 'Ana' },
};

describe('emailJobOptions', () => {
  it('usa los intentos y el backoff exponencial de la configuración', () => {
    expect(emailJobOptions({ attempts: 3, backoffMs: 1_500 })).toEqual({
      attempts: 3,
      backoff: { type: 'exponential', delay: 1_500 },
      removeOnComplete: { age: 86_400 },
    });
  });

  it('las esperas suman 75 s por defecto y 2 h 7 min como máximo', () => {
    const total = (attempts: number, delay: number) =>
      exponentialRetryDelays(attempts, delay).reduce((sum, ms) => sum + ms, 0);
    const { EMAIL_QUEUE_ATTEMPTS, EMAIL_QUEUE_BACKOFF_MS } = workerConfigSchema;
    expect(
      total(
        EMAIL_QUEUE_ATTEMPTS.defaultValue!,
        EMAIL_QUEUE_BACKOFF_MS.defaultValue!,
      ),
    ).toBe(75_000);
    // Máximos que acepta la configuración: con uno más, `parse` lanza.
    expect(() => EMAIL_QUEUE_ATTEMPTS.parse('9')).toThrow();
    expect(() => EMAIL_QUEUE_BACKOFF_MS.parse('60001')).toThrow();
    expect(
      total(
        EMAIL_QUEUE_ATTEMPTS.parse('8'),
        EMAIL_QUEUE_BACKOFF_MS.parse('60000'),
      ),
    ).toBe(127 * 60_000);
  });
});

describe('EmailQueueProducer', () => {
  function setup() {
    const add = jest.fn().mockResolvedValue({ id: request.idempotencyKey });
    return {
      add,
      producer: new EmailQueueProducer({ add, name: EMAIL_QUEUE }),
    };
  }

  it('encola con el contexto del request y jobId = clave idempotente', async () => {
    const { add, producer } = setup();
    const context = { requestId: 'req-1', tenantId: 'tenant-1' };
    await RequestContext.run(context, () => producer.enqueue(request));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      EMAIL_JOB_NAME,
      wrapJobData(request, context),
      { jobId: request.idempotencyKey },
    );
  });

  it('no encola unos datos no válidos', async () => {
    const { add, producer } = setup();
    await expect(
      producer.enqueue({ ...request, variables: { otp: '1' } }),
    ).rejects.toMatchObject({ code: 'invalid_job' });
    expect(add).not.toHaveBeenCalled();
  });
});
