import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { AppException, RequestContext, resolveRequestId } from '@app/common';
import { captureJobContext, sanitizeError } from '@app/queue';
import type { EmailJobPayload, EmailJobRequest } from './email-job';
import { EmailJobQueue, parseEmailRequest } from './email-queue';
import type { StoredEmailJob } from './email-queue';
import { EMAIL_TEMPLATE_VERSIONS } from './email-templates';
import type { NotificationEventType } from './event-catalog';
import { maskEmail } from './mask-email';
import { QUEUED_DELIVERY, toFailed, toRequeued } from './messages';
import type {
  MessageRepository,
  MessageTransition,
  NotificationMessageRecord,
} from './messages';
import type { NotificationDeliveryPolicy } from './preferences';

/**
 * Correo que pide otro módulo. No admite id ni clave idempotente: los genera el
 * servidor.
 */
export interface NotificationRequest {
  /** Del contexto del servidor, nunca de la petición. */
  readonly tenantId: string;
  /** Empresa a la que pertenece el mensaje; ausente si es de todo el tenant. */
  readonly companyId?: string | null;
  /**
   * Usuario destinatario, cuyas preferencias se consultan. `null` solo si aún no
   * tiene cuenta (p. ej. una invitación): no hay preferencias que consultar.
   */
  readonly userId: string | null;
  readonly to: string;
  readonly eventType: NotificationEventType;
  readonly variables: Readonly<Record<string, string>>;
  /** OTP o enlaces con token. Exigen `expiresAt`. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Instante UTC en que vence el código o el enlace. */
  readonly expiresAt?: string;
}

export type NotificationOutcome =
  | { readonly status: 'queued'; readonly message: NotificationMessageRecord }
  /** El usuario desactivó este tipo: no se registra ni se encola nada. */
  | { readonly status: 'suppressed' };

/**
 * Única entrada para enviar un correo: valida, consulta las preferencias,
 * registra el mensaje y lo encola. El resultado del envío lo escribe el Worker.
 */
export class NotificationSender {
  private readonly logger = new Logger(NotificationSender.name);

  constructor(
    private readonly messages: MessageRepository,
    private readonly queue: EmailJobQueue,
    private readonly policy: NotificationDeliveryPolicy,
  ) {}

  /**
   * Lanza `EmailSendError` si los datos no son válidos, antes de guardar nada.
   * Un fallo al leer las preferencias o al registrar se propaga sin encolar. Si
   * falla la cola, el mensaje queda `failed` y lanza `SERVICE_UNAVAILABLE`,
   * salvo que el job sí esté en ella.
   */
  async send(request: NotificationRequest): Promise<NotificationOutcome> {
    const { tenantId, userId, to, eventType, secrets, expiresAt } = request;
    const id = randomUUID();
    const job: EmailJobRequest = {
      idempotencyKey: id,
      to,
      template: eventType,
      templateVersion: EMAIL_TEMPLATE_VERSIONS[eventType],
      variables: request.variables,
      ...(secrets && { secrets }),
      ...(expiresAt !== undefined && { expiresAt }),
    };
    parseEmailRequest(job);
    if (!(await this.isAllowed(tenantId, userId, eventType))) {
      return { status: 'suppressed' };
    }

    const message: NotificationMessageRecord = {
      ...QUEUED_DELIVERY,
      id,
      tenantId,
      companyId: request.companyId ?? null,
      userId,
      channel: 'email',
      eventType,
      templateCode: job.template,
      templateVersion: job.templateVersion,
      recipient: maskEmail(to),
      idempotencyKey: id,
      retryOf: null,
      createdAt: new Date(),
    };
    await this.messages.create(message);
    // Sin job no hay datos con los que reintentar.
    const onFailure = toFailed({
      attempts: 0,
      retryable: false,
      failureReason: 'enqueue_failed',
    });
    await this.enqueue(message, job, onFailure);
    return { status: 'queued', message };
  }

  /**
   * Vuelve a encolar un mensaje `failed` y `retryable`, con otra clave. Quien
   * llama ya comprobó que puede acceder a él. `CONFLICT` si no se puede
   * reintentar: por su estado, porque otro reintento se adelantó, porque sus
   * datos o secretos ya no existen o porque el usuario desactivó este tipo.
   *
   * La clave se registra antes de encolar y no se deshace: si no consta que el
   * job llegara a la cola, el mensaje queda `failed` con ella. Si llegó, el
   * Worker encuentra el mensaje; si no, el siguiente reintento la repite, y
   * BullMQ no crea dos jobs con la misma.
   *
   * Como mucho queda un envío sustituido sin descartar, el de `retryOf`. Se
   * descarta antes de cambiar `retryOf`; si no se puede, no se reintenta.
   */
  async retry(
    message: NotificationMessageRecord,
  ): Promise<NotificationMessageRecord> {
    const { tenantId, userId, eventType, idempotencyKey, retryOf } = message;
    if (message.status !== 'failed' || !message.retryable) throw conflict();
    const find = (key: string) =>
      this.available(() => this.queue.find(tenantId, key));

    let key: string = randomUUID();
    let source = idempotencyKey;
    let stored = await find(source);
    let repeated = false;
    if (retryOf !== null) {
      if (!stored && message.failureReason === 'enqueue_failed') {
        repeated = true;
        key = idempotencyKey;
        source = retryOf;
        stored = await find(source);
      } else {
        // Su sustituto llegó a la cola: si sigue ahí porque entonces no se pudo
        // descartar, un `replay` repetiría el correo.
        await this.available(() => this.queue.discard(tenantId, retryOf));
      }
    }
    // Un job que no falló aún puede enviarse, o ya se envió.
    const job = stored?.failed ? retryJobOf(stored.payload, key) : undefined;
    if (!job || !(await this.isAllowed(tenantId, userId, eventType))) {
      throw conflict();
    }

    // Antes de encolar: de dos reintentos a la vez, solo uno pasa de aquí.
    const requeued = await this.messages.transition(
      tenantId,
      idempotencyKey,
      toRequeued(
        { idempotencyKey: key, retryOf: source },
        message.failureReason,
      ),
    );
    if (!requeued) throw conflict();
    await this.enqueue(
      requeued,
      job,
      toFailed({
        attempts: 0,
        retryable: true,
        failureReason: 'enqueue_failed',
      }),
      repeated,
    );
    // Después de encolar: hasta entonces es la única copia de los datos.
    await this.discard(message, source);
    return requeued;
  }

  private async isAllowed(
    tenantId: string,
    userId: string | null,
    eventType: NotificationEventType,
  ): Promise<boolean> {
    return (
      userId === null ||
      this.policy.isDeliveryAllowed(tenantId, userId, eventType, 'email')
    );
  }

  /**
   * Encola con el tenant del mensaje. Si falla y el job no aparece en la cola,
   * aplica `onFailure`; si aparece, solo se perdió la respuesta de Redis.
   *
   * Con una clave `repeated`, BullMQ no crea otro job si ya tenía uno. Si ese ya
   * falló, nadie volverá a escribir su resultado: `onFailure` y `CONFLICT`.
   *
   * Sin un `requestId` válido en el contexto, el que se genera es el mismo en el
   * job y en los avisos de aquí.
   */
  private enqueue(
    message: NotificationMessageRecord,
    job: EmailJobRequest,
    onFailure: MessageTransition,
    repeated = false,
  ): Promise<void> {
    const requestId = resolveRequestId(RequestContext.requestId());
    return RequestContext.run({ ...RequestContext.current(), requestId }, () =>
      this.enqueueWith(requestId, message, job, onFailure, repeated),
    );
  }

  private async enqueueWith(
    requestId: string,
    { id, tenantId }: NotificationMessageRecord,
    job: EmailJobRequest,
    onFailure: MessageTransition,
    repeated: boolean,
  ): Promise<void> {
    let confirmed = true;
    try {
      await RequestContext.run({ requestId, tenantId }, async () => {
        // Con un tenant que el sobre no admite, el Worker no sabría de quién es.
        if (captureJobContext().tenantId !== tenantId) {
          throw new Error('El tenant no es válido para la cola');
        }
        await this.queue.enqueue(job);
      });
    } catch (error) {
      this.logFailure('No se pudo encolar un mensaje', id, error);
      confirmed = false;
    }
    if (confirmed && !repeated) return;

    const stored = await this.findOrNull(tenantId, job.idempotencyKey);
    const alreadyFailed = repeated && stored?.failed === true;
    if (stored && !alreadyFailed) return;
    try {
      await this.messages.transition(tenantId, job.idempotencyKey, onFailure);
    } catch (error) {
      this.logFailure('Mensaje sin encolar que sigue queued', id, error);
    }
    throw alreadyFailed ? conflict() : new AppException('SERVICE_UNAVAILABLE');
  }

  /** `null` también si no se puede saber. */
  private async findOrNull(
    tenantId: string,
    key: string,
  ): Promise<StoredEmailJob | null> {
    try {
      return await this.queue.find(tenantId, key);
    } catch {
      return null;
    }
  }

  /** Nunca rechaza: el correo ya está encolado con otra clave. */
  private async discard(
    { id, tenantId }: NotificationMessageRecord,
    key: string,
  ): Promise<void> {
    try {
      await this.queue.discard(tenantId, key);
    } catch (error) {
      this.logFailure('No se pudo descartar el envío anterior', id, error);
    }
  }

  private async available<T>(use: () => Promise<T>): Promise<T> {
    try {
      return await use();
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo usar la cola de correo',
        ...describeError(error),
      });
      throw new AppException('SERVICE_UNAVAILABLE');
    }
  }

  private logFailure(msg: string, messageId: string, error: unknown): void {
    this.logger.error({ msg, messageId, ...describeError(error) });
  }
}

/**
 * Lo que se registra de un error: su tipo y su código (`ECONNREFUSED`, `OOM`). Ni
 * el original ni su mensaje: los de Redis pueden citar los datos del job.
 */
function describeError(error: unknown): { errorName: string; code?: string } {
  const { code, message } = error as { code?: unknown; message?: unknown };
  const known = [code, String(message).split(' ', 1)[0]].find(
    (text): text is string =>
      typeof text === 'string' && /^[A-Z_]{2,30}$/.test(text),
  );
  return {
    errorName: sanitizeError(error).errorName,
    ...(known !== undefined && { code: known }),
  };
}

const conflict = () => new AppException('CONFLICT');

/**
 * Nuevo job con los datos del fallido, otra clave y el plazo por defecto.
 * `undefined` si ya no se conservan, si llevaba secretos (se borran al fallar y
 * no se pueden recuperar) o si ya no son válidos.
 */
function retryJobOf(
  previous: EmailJobPayload | null,
  idempotencyKey: string,
): EmailJobRequest | undefined {
  if (!previous || previous.secrets || previous.secretsRemoved)
    return undefined;
  const { to, template, templateVersion, variables } = previous;
  const job: EmailJobRequest = {
    idempotencyKey,
    to,
    template,
    templateVersion,
    variables,
  };
  try {
    parseEmailRequest(job);
    return job;
  } catch {
    return undefined;
  }
}
