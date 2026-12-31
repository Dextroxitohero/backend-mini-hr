import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { EmailConfig } from '@app/config';
import {
  EmailSender,
  NullEmailSender,
  ResendEmailSender,
} from '@app/notifications';
import { WorkerModule } from '../worker.module';

const REDIS_URL = 'redis://:solo-prueba-unitaria@127.0.0.1:6379/0';
const RESEND_API_KEY = `re_${randomBytes(16).toString('hex')}`;
const EMAIL_FROM = 'Mini HR <no-reply@example.invalid>';

async function resolveSender(config: EmailConfig): Promise<EmailSender> {
  const moduleRef = await Test.createTestingModule({
    imports: [WorkerModule.register({ REDIS_URL, ...config })],
  }).compile();
  const sender = moduleRef.get(EmailSender, { strict: false });
  await moduleRef.close();
  return sender;
}

describe('NotificationsModule en el Worker', () => {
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

  it('production sin clave: el Worker no arranca', () => {
    expect(() =>
      WorkerModule.register({ REDIS_URL, NODE_ENV: 'production', EMAIL_FROM }),
    ).toThrow(/RESEND_API_KEY: es obligatoria/);
  });

  it('production sin remitente: no arranca y no muestra la clave', () => {
    let message = '';
    try {
      WorkerModule.register({
        REDIS_URL,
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
