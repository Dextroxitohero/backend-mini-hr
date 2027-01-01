import { randomUUID } from 'node:crypto';
import { RequestContext } from '@app/common';
import { workerConfigSchema } from '@app/config';
import { exponentialRetryDelays, wrapJobData } from '@app/queue';
import type { EmailJobRequest } from './email-job';
import {
  EMAIL_JOB_NAME,
  EMAIL_QUEUE,
  EmailQueueProducer,
  MAX_EMAIL_TTL_MS,
  emailJobOptions,
} from './email-queue';

const request: EmailJobRequest = {
  idempotencyKey: randomUUID(),
  to: 'persona@example.invalid',
  template: 'welcome',
  templateVersion: 1,
  variables: {
    firstName: 'Ana',
    companyName: 'Empresa',
    loginUrl: 'https://app.example.invalid/login',
  },
};
const otpRequest: EmailJobRequest = {
  ...request,
  template: 'otp',
  variables: { firstName: 'Ana' },
  secrets: { otp: '012345' },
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
  const NOW = Date.UTC(2026, 11, 31, 12, 0, 0);
  const TTL_MS = 600_000;
  const at = (ms: number) => new Date(NOW + ms).toISOString();

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function setup() {
    const add = jest.fn().mockResolvedValue({ id: request.idempotencyKey });
    const getJob = jest.fn();
    const discard = jest.fn().mockResolvedValue(true);
    return {
      add,
      getJob,
      discard,
      producer: new EmailQueueProducer(
        { add, getJob, name: EMAIL_QUEUE },
        { ttlMs: TTL_MS, deadLetter: { discard } },
      ),
    };
  }

  it('encola con el contexto, el plazo por defecto y jobId = tenant + UUID', async () => {
    const { add, producer } = setup();
    const context = { requestId: 'req-1', tenantId: 'tenant-1' };
    await RequestContext.run(context, () => producer.enqueue(request));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith(
      EMAIL_JOB_NAME,
      wrapJobData({ ...request, expiresAt: at(TTL_MS) }, context),
      { jobId: `tenant-1/${request.idempotencyKey}` },
    );
  });

  it('el mismo UUID en dos tenants son dos jobs; el tenant sale del contexto', async () => {
    const { add, producer } = setup();
    for (const tenantId of ['tenant-1', 'tenant-2', null]) {
      await RequestContext.run({ requestId: 'req-1', tenantId }, () =>
        producer.enqueue(request),
      );
    }
    const calls = add.mock.calls as [string, unknown, { jobId: string }][];
    expect(calls.map(([, , opts]) => opts.jobId)).toEqual([
      `tenant-1/${request.idempotencyKey}`,
      `tenant-2/${request.idempotencyKey}`,
      request.idempotencyKey,
    ]);
  });

  it('una clave que no es un UUID: error sin el valor y sin encolar', async () => {
    const { add, producer } = setup();
    const error: unknown = await producer
      .enqueue({ ...request, idempotencyKey: 'clave-privada' })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'invalid_job' });
    expect((error as Error).message).not.toContain('clave-privada');
    expect(add).not.toHaveBeenCalled();
  });

  it('respeta la fecha límite propia, hasta 24 h', async () => {
    // Literal: es lo que Resend recuerda la clave idempotente.
    expect(MAX_EMAIL_TTL_MS).toBe(24 * 60 * 60 * 1_000);
    const { add, producer } = setup();
    for (const expiresAt of [at(1), at(MAX_EMAIL_TTL_MS)]) {
      await producer.enqueue({ ...request, expiresAt });
      expect(add).toHaveBeenLastCalledWith(
        EMAIL_JOB_NAME,
        expect.objectContaining({ payload: { ...request, expiresAt } }),
        expect.anything(),
      );
    }
  });

  it.each([
    ['ya vencida', at(0), 'expired'],
    ['a más de 24 h', at(MAX_EMAIL_TTL_MS + 1), 'invalid_job'],
    ['con otro formato', 'mañana', 'invalid_job'],
  ])('no encola con una fecha límite %s', async (_name, expiresAt, code) => {
    const { add, producer } = setup();
    await expect(
      producer.enqueue({ ...request, expiresAt }),
    ).rejects.toMatchObject({ code });
    expect(add).not.toHaveBeenCalled();
  });

  it('exige expiresAt si hay secretos (L-4)', async () => {
    const { add, producer } = setup();
    await expect(producer.enqueue(otpRequest)).rejects.toMatchObject({
      code: 'invalid_job',
      message: expect.stringContaining('expiresAt') as string,
    });
    expect(add).not.toHaveBeenCalled();
    await producer.enqueue({ ...otpRequest, expiresAt: at(1) });
    expect(add).toHaveBeenCalledTimes(1);
  });

  const TOKEN = 'valor-sintetico-de-token';
  const LINK = 'https://app.example.invalid';
  it.each<[string, Partial<EmailJobRequest>, string]>([
    ['falta una variable', { variables: {} }, 'invalid_job'],
    [
      'un token en una variable no declarada (L-1)',
      { variables: { ...request.variables, link: `${LINK}/x?t=${TOKEN}` } },
      'invalid_job',
    ],
    [
      'un token en la query de loginUrl (L-1)',
      { variables: { ...request.variables, loginUrl: `${LINK}?t=${TOKEN}` } },
      'invalid_job',
    ],
    [
      'un token en un parámetro de ruta de loginUrl (L-1)',
      { variables: { ...request.variables, loginUrl: `${LINK}/;t=${TOKEN}` } },
      'invalid_job',
    ],
    [
      'un nombre con una URL (L-2)',
      { variables: { ...request.variables, companyName: `${LINK}/${TOKEN}` } },
      'invalid_job',
    ],
    [
      'un secreto que la plantilla no declara',
      { secrets: { otp: TOKEN }, expiresAt: at(1) },
      'invalid_job',
    ],
    ['otra versión', { templateVersion: 2 }, 'template_unavailable'],
    ['otra plantilla', { template: 'otra' }, 'template_unavailable'],
  ])(
    'no encola lo que la plantilla rechazaría: %s',
    async (_name, overrides, code) => {
      const { add, producer } = setup();
      const error: unknown = await producer
        .enqueue({ ...request, ...overrides })
        .catch((e: unknown) => e);
      expect(error).toMatchObject({ code });
      expect((error as Error).message).not.toContain(TOKEN);
      expect(add).not.toHaveBeenCalled();
    },
  );

  describe('find', () => {
    const payload = { ...request, expiresAt: at(TTL_MS) };

    it('devuelve los datos del job del tenant, con y sin sobre, y si falló', async () => {
      const { getJob, producer } = setup();
      const context = { requestId: 'req-1', tenantId: 'tenant-1' };
      for (const [data, failed] of [
        [wrapJobData(payload, context), true],
        [payload, false],
      ]) {
        const isFailed = () => Promise.resolve(failed);
        getJob.mockResolvedValueOnce({ data, isFailed });
        await expect(
          producer.find('tenant-1', request.idempotencyKey),
        ).resolves.toEqual({ failed, payload });
      }
      expect(getJob).toHaveBeenCalledWith(`tenant-1/${request.idempotencyKey}`);
    });

    it('null si el job no existe; sin datos, si no son válidos', async () => {
      const { getJob, producer } = setup();
      getJob.mockResolvedValueOnce(undefined).mockResolvedValueOnce({
        data: { invalid: true },
        isFailed: () => Promise.resolve(true),
      });
      const find = () => producer.find('tenant-1', request.idempotencyKey);
      await expect(find()).resolves.toBeNull();
      await expect(find()).resolves.toEqual({ failed: true, payload: null });
    });
  });

  describe('discard', () => {
    const id = `tenant-1/${request.idempotencyKey}`;

    it('descarta la entrada de la DLQ del job del tenant', async () => {
      const { discard, getJob, producer } = setup();
      await producer.discard('tenant-1', request.idempotencyKey);
      expect(discard).toHaveBeenCalledWith(
        id,
        expect.objectContaining({ name: EMAIL_QUEUE }),
      );
      expect(getJob).not.toHaveBeenCalled();
    });

    it.each([
      ['quita el job si falló', true, 1],
      ['no toca un job que no falló (caso negativo)', false, 0],
    ])('sin entrada: %s', async (_name, failed, removed) => {
      const { discard, getJob, producer } = setup();
      discard.mockResolvedValueOnce(false);
      const remove = jest.fn();
      getJob.mockResolvedValueOnce({
        isFailed: () => Promise.resolve(failed),
        remove,
      });
      await producer.discard('tenant-1', request.idempotencyKey);
      expect(getJob).toHaveBeenCalledWith(id);
      expect(remove).toHaveBeenCalledTimes(removed);
    });

    it('sin entrada ni job no hace nada', async () => {
      const { discard, producer } = setup();
      discard.mockResolvedValueOnce(false);
      await expect(
        producer.discard('tenant-1', request.idempotencyKey),
      ).resolves.toBeUndefined();
    });
  });

  it('no encola unos datos no válidos', async () => {
    const { add, producer } = setup();
    await expect(
      producer.enqueue({ ...request, variables: { otp: '1' } }),
    ).rejects.toMatchObject({ code: 'invalid_job' });
    expect(add).not.toHaveBeenCalled();
  });
});
