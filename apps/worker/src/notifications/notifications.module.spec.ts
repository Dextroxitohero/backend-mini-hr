import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { EmailConfig } from '@app/config';
import {
  CodeTemplateRenderer,
  EmailSender,
  EmailTemplateRenderer,
  MessageStatusWriter,
  NullEmailSender,
  ResendEmailSender,
} from '@app/notifications';
import { WorkerModule } from '../worker.module';
import { DiscardingMessageStatusWriter } from './discarding-message-status.writer';
import { EmailProcessor } from './email.processor';
import { EmailSecretsSweeper } from './email-secrets.sweeper';

// Sin Redis: Queue y Worker de BullMQ sustituidos por dobles.
jest.mock('bullmq', () => {
  class Base {
    on = jest.fn();
    close = jest.fn().mockResolvedValue(undefined);
    setGlobalConcurrency = jest.fn().mockResolvedValue(undefined);
    upsertJobScheduler = jest.fn().mockResolvedValue(undefined);
    getJobCountByTypes = jest.fn().mockResolvedValue(0);
    clean = jest.fn().mockResolvedValue([]);
    isRunning = () => true;
    isPaused = () => false;
    toKey = (type: string) => `mini-hr:email:${type}`;
    redis = { set: jest.fn().mockResolvedValue('OK') };
    getBackend = () => ({ client: Promise.resolve(this.redis) });
  }
  return {
    ...jest.requireActual<object>('bullmq'),
    Queue: class extends Base {
      constructor(
        readonly name: string,
        readonly opts: unknown,
      ) {
        super();
      }
    },
    Worker: class extends Base {
      constructor(readonly name: string) {
        super();
      }
    },
  };
});

const REDIS_URL = 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0';
const RESEND_API_KEY = `re_${randomBytes(16).toString('hex')}`;
const EMAIL_FROM = 'Mini HR <no-reply@example.invalid>';

const QUEUE_CONFIG = {
  EMAIL_QUEUE_ATTEMPTS: 3,
  EMAIL_QUEUE_BACKOFF_MS: 7_000,
  EMAIL_DLQ_RETENTION_DAYS: 3,
};

async function resolveSender(config: EmailConfig): Promise<EmailSender> {
  const moduleRef = await Test.createTestingModule({
    imports: [WorkerModule.register({ REDIS_URL, ...QUEUE_CONFIG, ...config })],
  }).compile();
  const sender = moduleRef.get(EmailSender, { strict: false });
  await moduleRef.close();
  return sender;
}

describe('NotificationsModule en el Worker', () => {
  /** Se cierra también si el test falla: sus temporizadores retienen a Jest. */
  let started: TestingModule | undefined;
  afterEach(async () => {
    await started?.close();
    started = undefined;
  });
  beforeAll(() => {
    Logger.overrideLogger(false);
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it.each(['development', 'test', 'staging'] as const)(
    '%s sin clave: provee el adaptador nulo',
    async (NODE_ENV) => {
      await expect(resolveSender({ NODE_ENV })).resolves.toBeInstanceOf(
        NullEmailSender,
      );
    },
  );

  it('con clave y remitente provee Resend, que usa el fetch global con ellos', async () => {
    const sender = await resolveSender({
      NODE_ENV: 'production',
      RESEND_API_KEY,
      EMAIL_FROM,
    });
    expect(sender).toBeInstanceOf(ResendEmailSender);

    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('{"id":"email-123"}'));
    try {
      await sender.send({
        to: 'persona@example.invalid',
        subject: 'Asunto',
        html: '<p>x</p>',
        text: 'x',
        idempotencyKey: 'k-1',
      });
      const init = fetch.mock.calls[0][1];
      expect(new Headers(init?.headers).get('Authorization')).toBe(
        `Bearer ${RESEND_API_KEY}`,
      );
      expect(JSON.parse(init?.body as string)).toMatchObject({
        from: EMAIL_FROM,
      });
    } finally {
      fetch.mockRestore();
    }
  });

  it('registra la cola email con la política configurada, su DLQ y el processor', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        WorkerModule.register({ REDIS_URL, ...QUEUE_CONFIG, NODE_ENV: 'test' }),
      ],
    }).compile();
    started = moduleRef;
    await moduleRef.init();
    const get = <T>(token: unknown) =>
      moduleRef.get<T>(token as string, { strict: false });

    const { opts, getJobCountByTypes, redis } = get<{
      opts: Queue['opts'];
      getJobCountByTypes: jest.Mock;
      redis: { set: jest.Mock };
    }>(getQueueToken('email'));
    expect(opts.defaultJobOptions).toEqual({
      attempts: 3,
      backoff: { type: 'exponential', delay: 7_000 },
      removeOnComplete: { age: 86_400 },
      removeOnFail: { age: 14 * 86_400 },
    });
    // El repaso de secretos usa esa cola y empieza al arrancar.
    expect(get(EmailSecretsSweeper)).toBeInstanceOf(EmailSecretsSweeper);
    expect(getJobCountByTypes).toHaveBeenCalled();
    // La señal de vida, también.
    await new Promise(setImmediate);
    expect(redis.set).toHaveBeenCalledTimes(1);
    // Sin persistencia: no se guarda el estado de los mensajes.
    expect(get(MessageStatusWriter)).toBeInstanceOf(
      DiscardingMessageStatusWriter,
    );
    expect(get(EmailTemplateRenderer)).toBeInstanceOf(CodeTemplateRenderer);
    const processor = get<EmailProcessor>(EmailProcessor);
    expect(processor.worker.name).toBe('email');
    expect(processor.deadLetter.name).toBe('email.dlq');
    await processor.deadLetter.purgeExpired();
    expect(
      get<{ clean: jest.Mock }>(getQueueToken('email.dlq')).clean,
    ).toHaveBeenCalledWith(3 * 86_400_000, 0, 'wait');
    const { calls } = (processor.worker.on as jest.Mock).mock;
    expect(calls.map(([event]) => event as string).sort()).toEqual([
      'completed',
      'error',
      'failed',
    ]);
  });

  it('production sin clave: el Worker no arranca', () => {
    expect(() =>
      WorkerModule.register({
        REDIS_URL,
        ...QUEUE_CONFIG,
        NODE_ENV: 'production',
        EMAIL_FROM,
      }),
    ).toThrow(/RESEND_API_KEY: es obligatoria/);
  });

  it('production sin remitente: no arranca y no muestra la clave', () => {
    let message = '';
    try {
      WorkerModule.register({
        REDIS_URL,
        ...QUEUE_CONFIG,
        NODE_ENV: 'production',
        RESEND_API_KEY,
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/EMAIL_FROM: es obligatorio/);
    expect(message).not.toContain(RESEND_API_KEY);
  });
});
