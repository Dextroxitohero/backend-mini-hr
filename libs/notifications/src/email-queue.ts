import { formatInstant } from '@app/common';
import { JobProducer, isJobEnvelope } from '@app/queue';
import type { DeadLetterQueue, DeadLetterSourceQueue } from '@app/queue';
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
  /** DLQ de la cola `email`, para `discard`. */
  readonly deadLetter: Pick<DeadLetterQueue, 'discard'>;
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

/** Job que la cola aún conserva. */
export interface StoredEmailJob {
  /** Falló del todo. Si es `false`: está pendiente, en curso o completado. */
  readonly failed: boolean;
  /** `null` si sus datos no son válidos. */
  readonly payload: EmailJobPayload | null;
}

/** Puerto de la cola de correo; también es el token de Nest. */
export abstract class EmailJobQueue {
  /** El tenant sale de `RequestContext`. */
  abstract enqueue(request: EmailJobRequest): Promise<unknown>;

  /** Job de una clave, en cualquier estado; `null` si no existe. */
  abstract find(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<StoredEmailJob | null>;

  /**
   * Quita un job fallido y su entrada de la DLQ, para que un `replay` no repita
   * el correo. No toca un job que no falló.
   */
  abstract discard(tenantId: string, idempotencyKey: string): Promise<void>;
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
  ): Promise<StoredEmailJob | null> {
    const id = emailMessageKey(tenantId, idempotencyKey);
    const job = (await this.queue.getJob(id)) as Job<unknown> | undefined;
    if (!job) return null;
    return { failed: await job.isFailed(), payload: payloadOf(job.data) };
  }

  async discard(tenantId: string, idempotencyKey: string): Promise<void> {
    await discardEmailJob(
      emailMessageKey(tenantId, idempotencyKey),
      this.queue,
      this.options.deadLetter,
    );
  }
}

/**
 * Quita un job fallido y su entrada de la DLQ. `id` es su `emailMessageKey`. No
 * toca un job que no falló.
 */
export async function discardEmailJob(
  id: string,
  queue: DeadLetterSourceQueue,
  deadLetter: Pick<DeadLetterQueue, 'discard'>,
): Promise<void> {
  if (await deadLetter.discard(id, queue)) return;
  // Aún sin entrada: la conciliación la crearía a partir del job.
  const job = (await queue.getJob(id)) as Job | undefined;
  if (job && (await job.isFailed())) await job.remove();
}

function payloadOf(data: unknown): EmailJobPayload | null {
  try {
    return parseEmailJob(isJobEnvelope(data) ? data.payload : data);
  } catch {
    // Datos no válidos, que el borrado de secretos descarta por completo.
    return null;
  }
}
