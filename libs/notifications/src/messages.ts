import type { EmailSendErrorCode } from './email-send-error';
import type {
  NotificationChannel,
  NotificationEventType,
} from './event-catalog';

/** `status` del contrato (contracts/API.md §12.1). */
export const MESSAGE_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'failed',
] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/**
 * `enqueue_failed`: se registró, pero no consta que llegara a la cola. `bounced`
 * y `suppressed`: salió, pero el proveedor avisó después de que no se entregó.
 */
export type MessageFailureReason =
  EmailSendErrorCode | 'enqueue_failed' | 'bounced' | 'suppressed';

/** Lo que cambia mientras se envía un mensaje. */
export interface MessageDelivery {
  readonly status: MessageStatus;
  /** Solo puede ser `true` con `failed`. */
  readonly retryable: boolean;
  /** Código fijo, nunca texto del proveedor. No sale en la API. */
  readonly failureReason: MessageFailureReason | null;
  /** Intentos del envío actual: un reintento manual empieza de cero. */
  readonly attempts: number;
  readonly provider: string | null;
  /** Id del proveedor (`id_externo`). */
  readonly providerMessageId: string | null;
  readonly sentAt: Date | null;
  readonly deliveredAt: Date | null;
}

/**
 * Mensaje registrado. Solo metadatos: ni cuerpo, ni variables, ni secretos, ni
 * la dirección completa, para que ningún adaptador pueda guardarlos.
 */
export interface NotificationMessageRecord extends MessageDelivery {
  /** UUID generado por el servidor. No cambia al reintentar. */
  readonly id: string;
  readonly tenantId: string;
  /** Empresa a la que pertenece; `null` si es de todo el tenant. */
  readonly companyId: string | null;
  /** Usuario destinatario; `null` si aún no tiene cuenta (invitación). */
  readonly userId: string | null;
  readonly channel: NotificationChannel;
  readonly eventType: NotificationEventType;
  readonly templateCode: string;
  readonly templateVersion: number;
  /** Destino enmascarado, o `null` si no se puede enmascarar. */
  readonly recipient: string | null;
  /**
   * UUID del envío actual: el primero es `id` y cada reintento genera otro. Es
   * único por tenant, y con él informa el Worker.
   */
  readonly idempotencyKey: string;
  /**
   * Clave del envío al que sustituyó el último reintento, o `null`. Si ese
   * reintento no llegó a la cola, los datos del correo siguen en su job.
   */
  readonly retryOf: string | null;
  readonly createdAt: Date;
}

export type MessageChanges = Partial<MessageDelivery> &
  Partial<Pick<NotificationMessageRecord, 'idempotencyKey' | 'retryOf'>>;

/** Cambio de estado y los estados desde los que se admite. */
export interface MessageTransition {
  readonly from: readonly MessageStatus[];
  /**
   * Si está, el mensaje debe tener además este motivo. Distingue dos fallos de la
   * misma clave.
   */
  readonly failureReason?: MessageFailureReason | null;
  readonly changes: MessageChanges;
}

/**
 * Puerto con el que el Worker informa del envío; también es el token de Nest.
 */
export abstract class MessageStatusWriter {
  /**
   * Aplica `changes` al mensaje del tenant cuyo envío actual es
   * `idempotencyKey`, solo si su estado está en `from` y, si se indica, su motivo
   * es `failureReason`. Es una única escritura condicional y devuelve el mensaje
   * resultante, o `null` si nada coincide: un aviso repetido, o de un envío que un
   * reintento ya sustituyó, no cambia nada.
   */
  abstract transition(
    tenantId: string,
    idempotencyKey: string,
    transition: MessageTransition,
  ): Promise<NotificationMessageRecord | null>;
}

/**
 * Puerto con el que el webhook localiza el mensaje de un aviso del proveedor;
 * también es el token de Nest.
 *
 * Es la única lectura sin tenant: el aviso no lo trae, y se deduce del mensaje.
 * Por eso solo se usa con un aviso de firma verificada, y lo que se escriba
 * después va por `MessageStatusWriter`, con el tenant del mensaje. El adaptador
 * exige que `(provider, providerMessageId)` sea único entre todos los tenants.
 */
export abstract class ProviderMessageLocator {
  /** Mensaje cuyo envío actual tiene ese id del proveedor, o `null`. */
  abstract findByProviderMessageId(
    provider: string,
    providerMessageId: string,
  ): Promise<NotificationMessageRecord | null>;
}

/** Último mensaje de una página: el siguiente va justo detrás. */
export interface MessagePosition {
  readonly createdAt: Date;
  readonly id: string;
}

export interface MessageListQuery {
  readonly status?: MessageStatus;
  readonly channel?: NotificationChannel;
  readonly eventType?: NotificationEventType;
  /**
   * Solo mensajes de estas empresas, sin los de todo el tenant. Ausente: sin
   * restricción de empresa.
   */
  readonly companyIds?: readonly string[];
  readonly descending: boolean;
  readonly limit: number;
  readonly after?: MessagePosition;
}

/**
 * Puerto del registro de mensajes; también es el token de Nest. Todo método
 * exige el tenant y filtra por él: un mensaje de otro tenant es como uno que no
 * existe.
 */
export abstract class MessageRepository extends MessageStatusWriter {
  /** `(tenantId, idempotencyKey)` es único. */
  abstract create(message: NotificationMessageRecord): Promise<void>;

  abstract findById(
    tenantId: string,
    messageId: string,
  ): Promise<NotificationMessageRecord | null>;

  /**
   * Como mucho `limit` mensajes posteriores a `after`, ordenados por `createdAt`
   * y, si empatan, por `id`; `descending` invierte los dos. Las fechas tienen
   * precisión de milisegundos: con más, el cursor saltaría o repetiría mensajes.
   */
  abstract list(
    tenantId: string,
    query: MessageListQuery,
  ): Promise<readonly NotificationMessageRecord[]>;
}

/** Estado con el que se registra un mensaje, y al que vuelve al reintentar. */
export const QUEUED_DELIVERY: MessageDelivery = {
  status: 'queued',
  retryable: false,
  failureReason: null,
  attempts: 0,
  provider: null,
  providerMessageId: null,
  sentAt: null,
  deliveredAt: null,
};

/** Un intento falló y queda otro: sigue `queued`. */
export const toAttempted = (attempts: number): MessageTransition => ({
  from: ['queued'],
  changes: { attempts },
});

/**
 * También desde `failed`: un `replay` desde la DLQ repite la misma clave, y un
 * `enqueue_failed` pudo llegar a la cola.
 */
export const toSent = (
  delivery: Pick<MessageDelivery, 'attempts'> & {
    readonly provider: string;
    readonly providerMessageId: string;
    readonly sentAt: Date;
  },
): MessageTransition => ({
  from: ['queued', 'failed'],
  changes: {
    ...delivery,
    status: 'sent',
    retryable: false,
    failureReason: null,
  },
});

export const toDelivered = (deliveredAt: Date): MessageTransition => ({
  from: ['sent'],
  changes: { status: 'delivered', deliveredAt },
});

export const toFailed = (
  failure: Pick<MessageDelivery, 'attempts' | 'retryable'> & {
    readonly failureReason: MessageFailureReason;
  },
): MessageTransition => ({
  from: ['queued'],
  changes: { ...failure, status: 'failed' },
});

/**
 * El proveedor avisó de que no se entregó. Conserva `attempts` y `sentAt`. No
 * cambia un `delivered`: un rebote posterior no es un cambio válido. Nunca es
 * reintentable: la dirección se borró del job al enviarlo.
 */
export const toUndelivered = (
  failureReason: MessageFailureReason,
): MessageTransition => ({
  from: ['queued', 'sent'],
  changes: { failureReason, retryable: false, status: 'failed' },
});

/**
 * Reintento manual del mismo mensaje: su clave y la del envío que sustituye.
 * `failureReason` es el que leyó quien reintenta: si cambió, otro se adelantó.
 */
export const toRequeued = (
  keys: Pick<NotificationMessageRecord, 'idempotencyKey'> & {
    readonly retryOf: string;
  },
  failureReason: MessageFailureReason | null,
): MessageTransition => ({
  from: ['failed'],
  failureReason,
  changes: { ...QUEUED_DELIVERY, ...keys },
});
