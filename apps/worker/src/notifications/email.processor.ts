import { InjectQueue, OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { RequestContext } from '@app/common';
import { UnrecoverableError } from 'bullmq';
import type { Job, Queue } from 'bullmq';
import {
  EMAIL_QUEUE,
  EmailSendError,
  EmailSender,
  EmailTemplateRenderer,
  MessageStatusWriter,
  discardEmailJob,
  emailMessageKey,
  isEmailJobExpired,
  parseEmailJob,
  toAttempted,
  toFailed,
  toSent,
  withoutEmailSecrets,
} from '@app/notifications';
import type {
  EmailJobPayload,
  EmailSendErrorCode,
  EmailSendResult,
  MessageTransition,
  NotificationMessageRecord,
  RenderedEmail,
} from '@app/notifications';
import {
  DeadLetterProcessor,
  DeadLetterQueue,
  InjectDeadLetterQueue,
  contextOfJob,
  restoreJobContext,
  sanitizeError,
} from '@app/queue';
import type { FailedEventOutcome, JobContext } from '@app/queue';
import { removeDeliveredEmail, removeSecrets } from './remove-secrets';
import { withRetries } from './with-retries';

/** Token con lo que se conserva un correo fallido en la DLQ, en ms. */
export const EMAIL_DLQ_RETENTION_MS = Symbol('EMAIL_DLQ_RETENTION_MS');

/** Fallo que BullMQ no reintenta. `message` empieza por `code`. */
export class PermanentEmailError extends UnrecoverableError {
  constructor(
    readonly code: EmailSendErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Envía los correos de la cola `email` (BE-07-002). BullMQ guarda en Redis el
 * mensaje y el stack de lo que se lance, así que todo error ajeno se sustituye
 * por uno de texto fijo: el original podría citar una variable de la plantilla.
 *
 * El estado del mensaje (BE-07-004) se escribe tras cada evento del Worker, no
 * durante el envío: un fallo al guardarlo se registra y nunca reenvía el correo.
 */
@Processor(EMAIL_QUEUE)
export class EmailProcessor extends DeadLetterProcessor<
  unknown,
  EmailSendResult
> {
  constructor(
    @InjectDeadLetterQueue(EMAIL_QUEUE) dlq: Queue,
    private readonly sender: EmailSender,
    private readonly renderer: EmailTemplateRenderer,
    private readonly messages: MessageStatusWriter,
    @Inject(EMAIL_DLQ_RETENTION_MS) retentionMs: number,
    @InjectQueue(EMAIL_QUEUE) private readonly queue: Queue,
  ) {
    super(
      new DeadLetterQueue(dlq, {
        sanitizeData: withoutEmailSecrets,
        retentionMs,
      }),
    );
  }

  protected async handle(
    payload: unknown,
    _job: Job,
    { tenantId }: JobContext,
  ): Promise<EmailSendResult> {
    try {
      return await this.deliver(payload, tenantId);
    } catch (error) {
      if (error instanceof PermanentEmailError) throw error;
      const failure = asSendError(error, 'unexpected');
      throw failure.retryable
        ? failure
        : new PermanentEmailError(failure.code, failure.message);
    }
  }

  private async deliver(
    payload: unknown,
    tenantId: string | null,
  ): Promise<EmailSendResult> {
    const job = parseEmailJob(payload);
    // Antes que `secretsRemoved`: el repaso también los borra al caducar.
    if (isEmailJobExpired(job)) throw new EmailSendError('expired');
    if (job.secretsRemoved) throw new EmailSendError('not_replayable');

    const result = await this.sender.send({
      to: job.to,
      ...this.render(job),
      idempotencyKey: emailMessageKey(tenantId, job.idempotencyKey),
    });
    if (result.simulated) {
      // `provider_unavailable` es reintentable cuando lo da un 5xx; aquí no hay
      // proveedor, y reintentar no lo cambia (spec 07-notifications, regla 1).
      throw new PermanentEmailError(
        'provider_unavailable',
        'provider_unavailable: Correo no enviado, sin proveedor configurado',
      );
    }
    return result;
  }

  private render(job: EmailJobPayload): RenderedEmail {
    try {
      const { subject, html, text } = this.renderer.render({
        template: job.template,
        templateVersion: job.templateVersion,
        variables: job.variables,
        secrets: job.secrets ?? {},
      });
      return { subject, html, text };
    } catch (error) {
      throw asSendError(error, 'render_failed');
    }
  }

  /**
   * El job completado se conserva 24 h para deduplicar; la dirección, las
   * variables y los secretos, no. Si aquí no se pueden borrar, lo hace
   * `EmailSecretsSweeper`.
   */
  @OnWorkerEvent('completed')
  onCompleted(job: Job, result: EmailSendResult): Promise<void> {
    // BullMQ avisa fuera del contexto de `process`.
    return RequestContext.run(contextOfJob(job), () =>
      this.afterCompleted(job, result),
    );
  }

  private async afterCompleted(
    job: Job,
    result: EmailSendResult,
  ): Promise<void> {
    const data: unknown = job.data;
    try {
      await removeDeliveredEmail(job);
    } catch (error) {
      this.logger.error({
        msg: 'No se pudieron borrar los datos de un job completado',
        queue: job.queueName,
        jobId: job.id,
        ...sanitizeError(error),
      });
    }
    const message = await this.record(
      job,
      toSent({
        provider: this.sender.provider,
        providerMessageId: result.providerMessageId,
        attempts: job.attemptsMade,
        sentAt: new Date(job.finishedOn ?? Date.now()),
      }),
      data,
    );
    if (message?.retryOf) await this.discardReplaced(job, message);
  }

  /**
   * Suele estar hecho: lo descarta quien reintenta, salvo que no supiera si el
   * job llegó a la cola o no pudiera. Un `replay` del envío sustituido repetiría
   * el correo.
   */
  private async discardReplaced(
    job: Job,
    { tenantId, retryOf }: NotificationMessageRecord,
  ): Promise<void> {
    try {
      await withRetries(() =>
        discardEmailJob(
          emailMessageKey(tenantId, retryOf!),
          this.queue,
          this.deadLetter,
        ),
      );
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo descartar el envío anterior',
        queue: job.queueName,
        jobId: job.id,
        ...sanitizeError(error),
      });
    }
  }

  protected override async afterFailed(
    outcome: FailedEventOutcome,
    job: Job,
    error: unknown,
  ): Promise<void> {
    const attempts = job.attemptsMade;
    // Con un reintento pendiente, los secretos todavía hacen falta.
    if (outcome === 'not-final') {
      await this.record(job, toAttempted(attempts));
      return;
    }
    const { code, retryable } = outcomeOf(error);
    try {
      await removeSecrets(job);
    } finally {
      await this.record(job, (payload) =>
        toFailed({
          attempts,
          failureReason: code,
          // Sin sus secretos no se puede volver a enviar.
          retryable: retryable && !payload.secrets && !payload.secretsRemoved,
        }),
      );
    }
  }

  /**
   * Escribe el estado del mensaje de este job y lo devuelve, o `null` si no
   * cambió ninguno. Nunca rechaza. `data`: los datos del job antes de limpiarlo.
   */
  private async record(
    job: Job,
    transition:
      MessageTransition | ((payload: EmailJobPayload) => MessageTransition),
    data: unknown = job.data,
  ): Promise<NotificationMessageRecord | null> {
    try {
      const { context, payload } = restoreJobContext(data);
      // Los mensajes son de un tenant: sin él no hay ninguno registrado.
      if (context.tenantId === null) return null;
      const { tenantId } = context;
      const email = parseEmailJob(payload);
      const change =
        typeof transition === 'function' ? transition(email) : transition;
      return await withRetries(() =>
        this.messages.transition(tenantId, email.idempotencyKey, change),
      );
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo guardar el estado de un mensaje',
        queue: job.queueName,
        jobId: job.id,
        ...sanitizeError(error),
      });
      return null;
    }
  }

  /** Sin este listener, BullMQ escribe los errores de Redis en `console`. */
  @OnWorkerEvent('error')
  onError(error: unknown): void {
    this.logger.error({
      msg: 'Error del Worker de correo',
      queue: EMAIL_QUEUE,
      ...sanitizeError(error),
    });
  }
}

/** Un error ajeno (p. ej. un job bloqueado) no dice si llegó a enviarse. */
function outcomeOf(error: unknown): {
  code: EmailSendErrorCode;
  retryable: boolean;
} {
  if (error instanceof PermanentEmailError) {
    return { code: error.code, retryable: false };
  }
  return asSendError(error, 'unexpected');
}

function asSendError(
  error: unknown,
  fallback: 'unexpected' | 'render_failed',
): EmailSendError {
  return error instanceof EmailSendError
    ? error
    : new EmailSendError(fallback, { reason: sanitizeError(error).errorName });
}
