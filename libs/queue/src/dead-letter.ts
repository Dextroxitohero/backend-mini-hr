import { formatInstant } from '@app/common';
import { UnrecoverableError } from 'bullmq';
import type { Job, JobsOptions, Queue } from 'bullmq';
import { restoreJobContext } from './job-context';
import type { JobContext } from './job-context';
import { sanitizeError } from './sanitize';

export { MAX_FAILED_REASON_LENGTH } from './sanitize';

export interface DeadLetterPayload {
  readonly originalQueue: string;
  readonly originalJobId: string;
  readonly name: string;
  /** Datos originales intactos (sobre incluido), para `replay`. */
  readonly data: unknown;
  /** Correlación del job (contracts/API.md §4), explícita para operación. */
  readonly requestId: string;
  readonly tenantId: string | null;
  /** Intentos realizados (el último incluido) y máximo configurado. */
  readonly attemptsMade: number;
  readonly maxAttempts: number;
  readonly errorName: string;
  /** Mensaje sin credenciales y truncado; sin stack trace. */
  readonly failedReason: string;
  readonly failedAt: string;
}

type FailedJob = Pick<
  Job,
  'id' | 'name' | 'data' | 'attemptsMade' | 'opts' | 'queueName'
>;

/**
 * ¿Es un fallo definitivo? Sí si el error es `UnrecoverableError` (no se debe
 * reintentar) o si se agotaron los intentos configurados. Pensado para el
 * evento `failed` de BullMQ, donde `attemptsMade` ya incluye el intento fallido.
 */
export function isFinalFailure(job: FailedJob, error: unknown): boolean {
  if (
    error instanceof UnrecoverableError ||
    (error instanceof Error && error.name === 'UnrecoverableError')
  ) {
    return true;
  }
  return job.attemptsMade >= (job.opts?.attempts ?? 1);
}

/**
 * Carga de la DLQ. `context` es el contexto ya restaurado del job; si falta,
 * se restaura de `job.data` (validado con §4, nunca de datos sin sobre).
 */
export function buildDeadLetter(
  job: FailedJob,
  error: unknown,
  now: Date = new Date(),
  context: JobContext = restoreJobContext(job.data).context,
): DeadLetterPayload {
  return {
    originalQueue: job.queueName,
    originalJobId: String(job.id),
    name: job.name,
    data: job.data as unknown,
    requestId: context.requestId,
    tenantId: context.tenantId,
    attemptsMade: job.attemptsMade,
    maxAttempts: job.opts?.attempts ?? 1,
    ...sanitizeError(error),
    failedAt: formatInstant(now),
  };
}

/** Sufijo de la DLQ de una cola (mismo que `deadLetterQueueName`). */
const DEAD_LETTER_SUFFIX = '.dlq';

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

/**
 * Resultado de intentar mover un job a la DLQ:
 * - `moved`: se añadió ahora.
 * - `duplicate`: ya estaba (notificación repetida o concurrente).
 * - `not-final`: quedan reintentos; no se toca la DLQ.
 * - `ignored`: evento sin job o sin id.
 */
export type DeadLetterOutcome = 'moved' | 'duplicate' | 'not-final' | 'ignored';

export interface MoveToDeadLetterOptions {
  readonly now?: Date;
  /** Contexto restaurado del job (si el llamador ya lo tiene). */
  readonly context?: JobContext;
}

type DlqQueue = Pick<Queue, 'add' | 'getJob' | 'getWaiting' | 'name'>;
type TargetQueue = Pick<Queue, 'add' | 'name'>;

/**
 * Operación de la DLQ de una cola: mover fallos definitivos, listar,
 * reprocesar y descartar.
 */
export class DeadLetterQueue {
  /** Movimientos en curso por id de DLQ: notificaciones concurrentes comparten uno. */
  private readonly inFlight = new Map<string, Promise<DeadLetterOutcome>>();

  constructor(private readonly dlq: DlqQueue) {}

  get name(): string {
    return this.dlq.name;
  }

  /**
   * Mueve el job a la DLQ si su fallo es definitivo. Idempotente: el id en la
   * DLQ es determinista (`dl-<id>`), se comprueba antes de añadir y las
   * llamadas concurrentes del mismo proceso comparten la misma operación.
   * Rechaza si la DLQ no es la de la cola del job.
   */
  moveToDeadLetter(
    job: FailedJob | undefined,
    error: unknown,
    options: MoveToDeadLetterOptions = {},
  ): Promise<DeadLetterOutcome> {
    if (!job || job.id === undefined || job.id === null) {
      return Promise.resolve('ignored');
    }
    if (!isFinalFailure(job, error)) return Promise.resolve('not-final');
    // Sin `assertQueueName`: un nombre inválido no debe lanzar de forma síncrona.
    if (this.dlq.name !== `${job.queueName}${DEAD_LETTER_SUFFIX}`) {
      return Promise.reject(
        new Error('La DLQ no corresponde a la cola del job'),
      );
    }
    const dlId = deadLetterJobId(String(job.id));
    const pending = this.inFlight.get(dlId);
    if (pending) return pending.then((): DeadLetterOutcome => 'duplicate');

    const operation = (async (): Promise<DeadLetterOutcome> => {
      if (await this.dlq.getJob(dlId)) return 'duplicate';
      const payload = buildDeadLetter(job, error, options.now, options.context);
      await this.dlq.add(payload.name, payload, {
        ...DEAD_LETTER_JOB_OPTIONS,
        jobId: dlId,
      });
      return 'moved';
    })();
    this.inFlight.set(dlId, operation);
    const clear = () => this.inFlight.delete(dlId);
    operation.then(clear, clear);
    return operation;
  }

  /**
   * Compatibilidad (BE-01-010): devuelve true si el fallo es definitivo y el
   * job está en la DLQ. Preferir `DeadLetterProcessor`, que lo hace solo.
   */
  async handleFailed(
    job: FailedJob | undefined,
    error: Error,
    now: Date = new Date(),
  ): Promise<boolean> {
    const outcome = await this.moveToDeadLetter(job, error, { now });
    return outcome === 'moved' || outcome === 'duplicate';
  }

  async list(limit = 50): Promise<DeadLetterPayload[]> {
    const jobs = await this.dlq.getWaiting(0, Math.max(limit, 1) - 1);
    return jobs.map((j) => j.data as DeadLetterPayload);
  }

  /**
   * Reencola el job en su cola original con un id nuevo (intentos desde cero)
   * y lo quita de la DLQ. Los datos se reencolan intactos: el sobre conserva
   * el `requestId` original. Devuelve el id del job nuevo.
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
