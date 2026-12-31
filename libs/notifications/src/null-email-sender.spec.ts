import { Logger } from '@nestjs/common';
import type { EmailMessage } from './email-sender';
import { EmailSendError } from './email-send-error';
import { NullEmailSender } from './null-email-sender';

const message: EmailMessage = {
  to: 'persona.privada@correo.example.com',
  subject: 'Asunto confidencial',
  html: '<p>Cuerpo confidencial</p>',
  text: 'Cuerpo confidencial',
  idempotencyKey: 'invitation/msg-1',
};

describe('NullEmailSender', () => {
  const lines: unknown[][] = [];
  const record = (...args: unknown[]) => void lines.push(args);

  beforeEach(() => {
    lines.length = 0;
    Logger.overrideLogger({ log: record, error: record, warn: record });
  });
  afterAll(() => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
  });

  it('no llama a la red, devuelve un id sintético y registra el envío sin PII', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error());
    const result = await new NullEmailSender().send(message);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();

    expect(result.simulated).toBe(true);
    expect(result.providerMessageId).toMatch(/^null-[0-9a-f-]{36}$/);
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toMatchObject({
      recipient: 'p***@c***.com',
      providerMessageId: result.providerMessageId,
    });
    const text = JSON.stringify(lines);
    for (const secret of [
      'persona.privada',
      'correo',
      'Asunto',
      'confidencial',
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('cada envío tiene un id distinto', async () => {
    const sender = new NullEmailSender();
    const [a, b] = await Promise.all([
      sender.send(message),
      sender.send(message),
    ]);
    expect(a.providerMessageId).not.toBe(b.providerMessageId);
  });

  it('rechaza lo mismo que el adaptador real y no lo registra', async () => {
    await expect(
      new NullEmailSender().send({ ...message, to: 'sin-arroba' }),
    ).rejects.toBeInstanceOf(EmailSendError);
    expect(lines).toEqual([]);
  });
});
