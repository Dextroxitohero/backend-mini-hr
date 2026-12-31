import { EmailSendError } from './email-send-error';

export interface EmailMessage {
  /** Una sola dirección, sin nombre. */
  readonly to: string;
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  /**
   * Identifica el mensaje, no el intento: los reintentos repiten la misma clave
   * y el mismo contenido. 1–256 caracteres ASCII visibles. Viaja al proveedor,
   * así que no debe contener datos personales.
   */
  readonly idempotencyKey: string;
}

export interface EmailSendResult {
  readonly providerMessageId: string;
  /** `true` si no se envió nada (adaptador nulo): nunca cuenta como enviado. */
  readonly simulated: boolean;
}

/**
 * Puerto de envío de correo; también es el token de Nest. Todo fallo se lanza
 * como `EmailSendError`.
 */
export abstract class EmailSender {
  /** Nombre con el que se registra el proveedor de un mensaje enviado. */
  abstract readonly provider: string;

  abstract send(message: EmailMessage): Promise<EmailSendResult>;
}

const RECIPIENT =
  /^[^\s\p{C}@<>,;:"()[\]\\]{1,64}@[^\s\p{C}@<>,;:"()[\]\\]{1,253}$/u;
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,256}$/;
const CONTROL = /\p{Cc}/u;

export function isRecipient(address: string): boolean {
  return RECIPIENT.test(address);
}

/** Rechaza, antes de llamar al proveedor, lo que ningún reintento arreglaría. */
export function assertSendable(message: EmailMessage): void {
  if (!isRecipient(message.to)) {
    throw new EmailSendError('invalid_recipient');
  }
  if (
    !IDEMPOTENCY_KEY.test(message.idempotencyKey) ||
    message.subject.trim() === '' ||
    CONTROL.test(message.subject)
  ) {
    throw new EmailSendError('invalid_message');
  }
}
