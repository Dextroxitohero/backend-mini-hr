import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import {
  EmailMessage,
  EmailSender,
  EmailSendResult,
  assertSendable,
} from './email-sender';
import { maskEmail } from './mask-email';

/**
 * Adaptador sin proveedor (fuera de `production`): no envía nada. Valida igual
 * que el real y registra el intento sin asunto, cuerpo ni dirección completa.
 */
export class NullEmailSender extends EmailSender {
  readonly provider = 'null';
  private readonly logger = new Logger(NullEmailSender.name);

  // `async` para que un mensaje inválido rechace la promesa y no lance.
  // eslint-disable-next-line @typescript-eslint/require-await
  async send(message: EmailMessage): Promise<EmailSendResult> {
    assertSendable(message);
    const providerMessageId = `null-${randomUUID()}`;
    this.logger.log({
      msg: 'Correo no enviado: sin proveedor configurado',
      recipient: maskEmail(message.to),
      providerMessageId,
    });
    return { providerMessageId, simulated: true };
  }
}
