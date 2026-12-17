import { formatInstant } from '@app/common';
import { UnrecoverableError } from 'bullmq';
import type { Job, JobsOptions, Queue } from 'bullmq';

/** Máximo de caracteres del motivo de fallo que se guarda en la DLQ. */
export const MAX_FAILED_REASON_LENGTH = 500;

export interface DeadLetterPayload {
  readonly originalQueue: string;
  readonly originalJobId: string;
  readonly name: string;
  readonly data: unknown;
  readonly attemptsMade: number;
  readonly errorName: string;
  /** Mensaje truncado; sin stack trace (puede revelar rutas o datos). */
  readonly failedReason: string;
  readonly failedAt: string;
}

type FailedJob = Pick<
  Job,
  'id' | 'name' | 'data' | 'attemptsMade' | 'opts' | 'queueName'
>;

/**
 * ¿Es un fallo definitivo? Sí si el error es `UnrecoverableError` (no se debe
 * reintentar) o si se agotaron los intentos configurados.
 */
export function isFinalFailure(job: FailedJob, error: Error): boolean {
  if (
    error instanceof UnrecoverableError ||
    error.name === 'UnrecoverableError'
  ) {
    return true;
  }
  return job.attemptsMade >= (job.opts.attempts ?? 1);
}

export function buildDeadLetter(
  job: FailedJob,
  error: Error,
  now: Date = new Date(),
): DeadLetterPayload {
  const message = error.message ?? '';
  return {
    originalQueue: job.queueName,
    originalJobId: String(job.id),
    name: job.name,
    data: job.data as unknown,
    attemptsMade: job.attemptsMade,
    errorName: error.name,
    failedReason:
      message.length > MAX_FAILED_REASON_LENGTH
        ? `${message.slice(0, MAX_FAILED_REASON_LENGTH)}…`
        : message,
    failedAt: formatInstant(now),
  };
}

/** Id determinista en la DLQ: un mismo fallo definitivo no se duplica. */
export function deadLetterJobId(originalJobId: string): string {
  return `dl-${originalJobId}`;
}

/** Los jobs de la DLQ no se procesan ni se reintentan: esperan acción operativa. */
const DEAD_LETTER_JOB_OPTIONS: JobsOptions = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: false,
};

type DlqQueue = Pick<Queue, 'add' | 'getJob' | 'getWaiting' | 'name'>;
type TargetQueue = Pick<Queue, 'add' | 'name'>;

/**
 * Operación de la DLQ de una cola: mover fallos definitivos, listar,
 * reprocesar y descartar.
 */
export class DeadLetterQueue {
  constructor(private readonly dlq: DlqQueue) {}

  /** Llamar desde el evento `failed` del Worker. Devuelve true si se movió a la DLQ. */
  async handleFailed(
    job: FailedJob | undefined,
    error: Error,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (!job || !isFinalFailure(job, error)) return false;
    const payload = buildDeadLetter(job, error, now);
    await this.dlq.add(payload.name, payload, {
      ...DEAD_LETTER_JOB_OPTIONS,
      jobId: deadLetterJobId(payload.originalJobId),
    });
    return true;
  }

  async list(limit = 50): Promise<DeadLetterPayload[]> {
    const jobs = await this.dlq.getWaiting(0, Math.max(limit, 1) - 1);
    return jobs.map((j) => j.data as DeadLetterPayload);
  }

  /**
   * Reencola el job en su cola original con un id nuevo (intentos desde cero)
   * y lo quita de la DLQ. Devuelve el id del job nuevo.
   */
  async replay(originalJobId: string, target: TargetQueue): Promise<string> {
    const dlJob = await this.dlq.getJob(deadLetterJobId(originalJobId));
    if (!dlJob) {
      throw new Error('El job no está en la DLQ');
    }
    const payload = dlJob.data as DeadLetterPayload;
    if (payload.originalQueue !== target.name) {
      throw new Error('La cola destino no coincide con la cola original');
    }
    const replayed = await target.add(payload.name, payload.data);
    await dlJob.remove();
    return String(replayed.id);
  }

  /** Descarta definitivamente un job de la DLQ. */
  async discard(originalJobId: string): Promise<boolean> {
    const dlJob = await this.dlq.getJob(deadLetterJobId(originalJobId));
    if (!dlJob) return false;
    await dlJob.remove();
    return true;
  }
}
