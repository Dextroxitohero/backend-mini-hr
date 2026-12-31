import { OnWorkerEvent, Processor } from '@nestjs/bullmq';
import { UnrecoverableError } from 'bullmq';
import type { Job, Queue } from 'bullmq';
import {
  EMAIL_QUEUE,
  EmailSendError,
  EmailSender,
  EmailTemplateRenderer,
  emailMessageKey,
  isEmailJobExpired,
  parseEmailJob,
  withoutEmailSecrets,
} from '@app/notifications';
import type {
  EmailJobPayload,
  EmailSendErrorCode,
  EmailSendResult,
  RenderedEmail,
} from '@app/notifications';
import {
  DeadLetterProcessor,
  DeadLetterQueue,
  InjectDeadLetterQueue,
  sanitizeError,
} from '@app/queue';
import type { FailedEventOutcome, JobContext } from '@app/queue';
import { removeSecrets } from './remove-secrets';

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
  ) {
    super(new DeadLetterQueue(dlq, { sanitizeData: withoutEmailSecrets }));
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
   * El job completado se conserva 24 h para deduplicar; sus secretos, no. Si
   * aquí no se pueden borrar, lo hace `EmailSecretsSweeper`.
   */
  @OnWorkerEvent('completed')
  async onCompleted(job: Job): Promise<void> {
    try {
      await removeSecrets(job);
    } catch (error) {
      this.logger.error({
        msg: 'No se pudieron borrar los secretos de un job completado',
        queue: job.queueName,
        jobId: job.id,
        ...sanitizeError(error),
      });
    }
  }

  protected override async afterFailed(
    outcome: FailedEventOutcome,
    job: Job,
  ): Promise<void> {
    // Con un reintento pendiente todavía hacen falta.
    if (outcome !== 'not-final') await removeSecrets(job);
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

function asSendError(
  error: unknown,
  fallback: 'unexpected' | 'render_failed',
): EmailSendError {
  return error instanceof EmailSendError
    ? error
    : new EmailSendError(fallback, { reason: sanitizeError(error).errorName });
}
