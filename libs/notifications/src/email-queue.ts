import { JobProducer } from '@app/queue';
import type { DefaultJobOptions, Job, Queue } from 'bullmq';
import { parseEmailJob } from './email-job';
import type { EmailJobPayload, EmailJobRequest } from './email-job';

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

/** Encola correos. `queue` es la cola `email` registrada con `emailJobOptions`. */
export class EmailQueueProducer {
  private readonly producer: JobProducer<EmailJobPayload>;

  constructor(queue: Pick<Queue, 'add' | 'name'>) {
    this.producer = new JobProducer(queue);
  }

  /**
   * Rechaza con `EmailSendError` si los datos no son válidos. Una clave que ya
   * tiene job (pendiente, completado o fallido) no crea otro.
   */
  async enqueue(request: EmailJobRequest): Promise<Job> {
    const payload = parseEmailJob(request);
    return this.producer.enqueue(EMAIL_JOB_NAME, payload, {
      jobId: payload.idempotencyKey,
    });
  }
}
