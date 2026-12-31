import { formatInstant } from '@app/common';
import { JobProducer, isJobEnvelope } from '@app/queue';
import type { DefaultJobOptions, Job, Queue } from 'bullmq';
import { emailMessageKey, parseEmailJob } from './email-job';
import type { EmailJobPayload, EmailJobRequest } from './email-job';
import { EmailSendError } from './email-send-error';
import { assertTemplateValues } from './email-templates';

export const EMAIL_QUEUE = 'email';
export const EMAIL_JOB_NAME = 'send-email';

/**
 * Señal de vida del Worker de correo: `mini-hr:email:worker-heartbeat` en Redis,
 * con el instante del último latido. Caduca sola, así que si no existe no hay
 * ningún Worker consumiendo la cola.
 */
export const EMAIL_WORKER_HEARTBEAT = 'worker-heartbeat';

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

/**
 * Valida un correo antes de encolarlo, sin guardar nada: formato, valores de su
 * plantilla y fecha límite. Así, lo que la plantilla rechazaría no llega a Redis
 * ni a la DLQ. Lanza `EmailSendError`, sin ningún valor.
 */
export function parseEmailRequest(
  request: EmailJobRequest,
  ttlMs: number = MAX_EMAIL_TTL_MS,
): EmailJobPayload {
  const { secrets = {}, expiresAt } = request;
  // El plazo de la cola no sabe cuándo vence el código.
  if (expiresAt === undefined && Object.keys(secrets).length > 0) {
    throw new EmailSendError('invalid_job', {
      reason: 'expiresAt es obligatorio con secrets',
    });
  }
  const now = Date.now();
  const payload = parseEmailJob({
    ...request,
    expiresAt: expiresAt ?? formatInstant(new Date(now + ttlMs)),
  });
  assertTemplateValues({ ...payload, secrets: payload.secrets ?? {} });
  const remaining = Date.parse(payload.expiresAt) - now;
  if (remaining <= 0) throw new EmailSendError('expired');
  if (remaining > MAX_EMAIL_TTL_MS) {
    throw new EmailSendError('invalid_job', { reason: 'expiresAt' });
  }
  return payload;
}

/** Puerto de la cola de correo; también es el token de Nest. */
export abstract class EmailJobQueue {
  /** El tenant sale de `RequestContext`. */
  abstract enqueue(request: EmailJobRequest): Promise<unknown>;

  /** Datos de un job que la cola aún conserva, en cualquier estado. */
  abstract find(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<EmailJobPayload | null>;
}

/** Encola correos. `queue` es la cola `email` registrada con `emailJobOptions`. */
export class EmailQueueProducer extends EmailJobQueue {
  private readonly producer: JobProducer<EmailJobPayload>;

  constructor(
    private readonly queue: Pick<Queue, 'add' | 'getJob' | 'name'>,
    private readonly options: EmailProducerOptions,
  ) {
    super();
    this.producer = new JobProducer(queue);
  }

  /**
   * Rechaza con `EmailSendError` si los datos no son válidos o el correo ya
   * caducó. Una clave que ya tiene job en su tenant (pendiente, completado o
   * fallido) no crea otro.
   */
  async enqueue(request: EmailJobRequest): Promise<Job> {
    const payload = parseEmailRequest(request, this.options.ttlMs);
    return this.producer.enqueue(EMAIL_JOB_NAME, payload, ({ tenantId }) => ({
      jobId: emailMessageKey(tenantId, payload.idempotencyKey),
    }));
  }

  async find(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<EmailJobPayload | null> {
    const id = emailMessageKey(tenantId, idempotencyKey);
    const job = (await this.queue.getJob(id)) as Job<unknown> | undefined;
    if (!job) return null;
    try {
      return parseEmailJob(
        isJobEnvelope(job.data) ? job.data.payload : job.data,
      );
    } catch {
      // Datos no válidos, que el borrado de secretos descarta por completo.
      return null;
    }
  }
}
