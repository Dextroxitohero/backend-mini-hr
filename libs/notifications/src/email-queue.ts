import { formatInstant } from '@app/common';
import { JobProducer } from '@app/queue';
import type { DefaultJobOptions, Job, Queue } from 'bullmq';
import { emailMessageKey, parseEmailJob } from './email-job';
import type { EmailJobPayload, EmailJobRequest } from './email-job';
import { EmailSendError } from './email-send-error';

export const EMAIL_QUEUE = 'email';
export const EMAIL_JOB_NAME = 'send-email';

/** `EMAIL_QUEUE_ATTEMPTS` y `EMAIL_QUEUE_BACKOFF_MS` (`@app/config`). */
export interface EmailRetryPolicy {
  readonly attempts: number;
  readonly backoffMs: number;
}

/**
 * Política de la cola `email`. Va en la cola y no en cada job para que un
 * `replay` desde la DLQ también la use.
 */
export function emailJobOptions(policy: EmailRetryPolicy): DefaultJobOptions {
  return {
    attempts: policy.attempts,
    backoff: { type: 'exponential', delay: policy.backoffMs },
    // Sin `count`: borrar antes un job completado reduciría la deduplicación.
    removeOnComplete: { age: 86_400 },
  };
}

/**
 * Plazo máximo de un correo. Coincide con lo que Resend recuerda la clave
 * idempotente: un reintento nunca llega cuando ya podría duplicar el envío.
 */
export const MAX_EMAIL_TTL_MS = 86_400_000;

export interface EmailProducerOptions {
  /** Plazo de los correos sin `expiresAt`: `EMAIL_QUEUE_TTL_MS`. */
  readonly ttlMs: number;
}

/** Encola correos. `queue` es la cola `email` registrada con `emailJobOptions`. */
export class EmailQueueProducer {
  private readonly producer: JobProducer<EmailJobPayload>;

  constructor(
    queue: Pick<Queue, 'add' | 'name'>,
    private readonly options: EmailProducerOptions,
  ) {
    this.producer = new JobProducer(queue);
  }

  /**
   * Rechaza con `EmailSendError` si los datos no son válidos o el correo ya
   * caducó. Una clave que ya tiene job en su tenant (pendiente, completado o
   * fallido) no crea otro.
   */
  async enqueue(request: EmailJobRequest): Promise<Job> {
    const now = Date.now();
    const payload = parseEmailJob({
      ...request,
      expiresAt:
        request.expiresAt ?? formatInstant(new Date(now + this.options.ttlMs)),
    });
    const remaining = Date.parse(payload.expiresAt) - now;
    if (remaining <= 0) throw new EmailSendError('expired');
    if (remaining > MAX_EMAIL_TTL_MS) {
      throw new EmailSendError('invalid_job', { reason: 'expiresAt' });
    }
    return this.producer.enqueue(EMAIL_JOB_NAME, payload, ({ tenantId }) => ({
      jobId: emailMessageKey(tenantId, payload.idempotencyKey),
    }));
  }
}
