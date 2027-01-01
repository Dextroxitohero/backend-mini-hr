import type { MessageFailureReason } from './messages';

/** Nombre con el que se registra el proveedor en un mensaje enviado. */
export const RESEND_PROVIDER = 'resend';

/** Lo que un aviso dice del mensaje. */
export type DeliveryOutcome =
  | { readonly kind: 'delivered'; readonly at: Date }
  | {
      readonly kind: 'failed';
      readonly failureReason: MessageFailureReason;
      /** Un envío idéntico podría llegar. No tiene en cuenta los secretos. */
      readonly retryable: boolean;
    };

export interface DeliveryEvent {
  /** Tipo de Resend, o `unknown`. Se puede registrar. */
  readonly type: string;
  readonly providerMessageId: string | null;
  /** `null` si el aviso no cambia el estado de ningún mensaje. */
  readonly outcome: DeliveryOutcome | null;
}

const EVENT_TYPE = /^[a-z_]+(?:\.[a-z_]+){1,3}$/;
const MAX_TYPE_LENGTH = 64;
const MAX_ID_LENGTH = 256;
const INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** `Temporary` es como lo llama la referencia del evento; la guía, `Transient`. */
const SOFT_BOUNCES: readonly unknown[] = ['Transient', 'Temporary'];
/** Rebotes temporales que el mismo correo volvería a provocar. */
const CONTENT_BOUNCES: readonly unknown[] = [
  'MessageTooLarge',
  'ContentRejected',
  'AttachmentRejected',
];

/**
 * Interpreta un aviso de Resend **con la firma ya verificada**. Nunca lanza: lo
 * que no entiende no tiene `outcome`. No devuelve direcciones, asunto ni textos
 * del proveedor. El mapeo está en el README.
 */
export function parseResendEvent(body: Buffer, now: Date): DeliveryEvent {
  const event = asRecord(parseJson(body));
  const data = asRecord(event.data);
  const { type } = event;
  const { email_id: id } = data;
  return {
    type:
      typeof type === 'string' &&
      type.length <= MAX_TYPE_LENGTH &&
      EVENT_TYPE.test(type)
        ? type
        : 'unknown',
    providerMessageId:
      typeof id === 'string' && id !== '' && id.length <= MAX_ID_LENGTH
        ? id
        : null,
    outcome: outcomeOf(type, event, data, now),
  };
}

function outcomeOf(
  type: unknown,
  event: Record<string, unknown>,
  data: Record<string, unknown>,
  now: Date,
): DeliveryOutcome | null {
  switch (type) {
    case 'email.delivered':
      return { kind: 'delivered', at: instantOf(event.created_at) ?? now };
    case 'email.bounced': {
      const bounce = asRecord(data.bounce);
      return {
        kind: 'failed',
        failureReason: 'bounced',
        retryable:
          SOFT_BOUNCES.includes(bounce.type) &&
          !CONTENT_BOUNCES.includes(bounce.subType),
      };
    }
    case 'email.failed':
      return { kind: 'failed', failureReason: 'rejected', retryable: false };
    case 'email.suppressed':
      return { kind: 'failed', failureReason: 'suppressed', retryable: false };
    default:
      return null;
  }
}

function instantOf(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !INSTANT.test(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}
