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
  /**
   * Solo si un `replay` ya lo reencoló pero no terminó de quitar la entrada
   * (caída a medias): id del job nuevo. Repetir `replay` completa el resto.
   */
  readonly replayedJobId?: string;
}

type FailedJob = Pick<
  Job,
  'id' | 'name' | 'data' | 'attemptsMade' | 'opts' | 'queueName'
> &
  Partial<Pick<Job, 'finishedOn'>>;

function isUnrecoverable(error: unknown): boolean {
  return (
    error instanceof UnrecoverableError ||
    (error instanceof Error && error.name === 'UnrecoverableError')
  );
}

/**
 * ¿Es un fallo definitivo? No se recalcula con `attemptsMade >= attempts`:
 * se usa la decisión real de BullMQ 6.7.15. `Job.moveToFailed` solo fija
 * `finishedOn` cuando el job pasa a `failed` (no habrá reintento), sea cual
 * sea el motivo: intentos agotados, `backoffStrategy` que devuelve -1,
 * `maxStartedAttempts` de la cola o `UnrecoverableError` (también el que crea
 * el Worker para jobs stalled por encima de `maxStalledCount` o por encima de
 * `maxStartedAttempts` del Worker). En un reintento (`moveToDelayed` /
 * `retryJob`) `finishedOn` no se fija. `UnrecoverableError` se conserva como
 * señal explícita. Pensado para el evento `failed` del Worker, que se emite
 * después de `moveToFailed`.
 */
export function isFinalFailure(job: FailedJob, error: unknown): boolean {
  if (isUnrecoverable(error)) return true;
  return typeof job.finishedOn === 'number' && job.finishedOn > 0;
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

/**
 * Id determinista del reintento de una entrada de la DLQ. Incluye `failedAt`
 * (fijo mientras exista la entrada): repetir el mismo `replay` da el mismo id
 * y BullMQ no lo duplica, pero un fallo posterior de un job que reutilice el
 * id original (`jobId` propio del productor) da otro id y sí se reencola.
 */
export function replayJobId(
  entry: Pick<DeadLetterPayload, 'originalJobId' | 'failedAt'>,
): string {
  // Sin `:` (BullMQ lo restringe en ids propios): `failedAt` va en ms.
  return `replay-${entry.originalJobId}-${Date.parse(entry.failedAt)}`;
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
 * - `not-final`: BullMQ lo va a reintentar; no se toca la DLQ.
 * - `ignored`: evento sin job o sin id.
 */
export type DeadLetterOutcome = 'moved' | 'duplicate' | 'not-final' | 'ignored';

export interface MoveToDeadLetterOptions {
  readonly now?: Date;
  /** Contexto restaurado del job (si el llamador ya lo tiene). */
  readonly context?: JobContext;
  /**
   * El job se leyó del conjunto `failed` de su cola (conciliación): el fallo
   * ya es definitivo aunque falte `finishedOn`.
   */
  readonly knownFailed?: boolean;
}

type DlqQueue = Pick<Queue, 'add' | 'getJob' | 'getWaiting' | 'name'>;
/** Cola original para `replay`/`discard`: reencolar y retirar el original. */
export type DeadLetterSourceQueue = Pick<Queue, 'add' | 'getJob' | 'name'>;
/** Cola original vista por la conciliación: solo se leen sus `failed`. */
export type FailedJobSource = Pick<Queue, 'getFailed' | 'name'>;

/** Límites de un barrido de conciliación. */
export interface ReconcileOptions {
  /** Jobs por página de `getFailed` (1..1000; por defecto 100). */
  readonly pageSize?: number;
  /** Máximo de jobs examinados por barrido (1..10000; por defecto 1000). */
  readonly maxJobs?: number;
  readonly now?: Date;
}

/** Resultado de un barrido de conciliación. */
export interface ReconcileReport {
  readonly scanned: number;
  readonly moved: number;
  readonly duplicate: number;
  /** Huecos de `getFailed` (job eliminado entre la lectura y la carga). */
  readonly skipped: number;
  /** Jobs que no se pudieron escribir en la DLQ (vuelven en el siguiente barrido). */
  readonly errors: number;
}

export const DEFAULT_RECONCILE_PAGE_SIZE = 100;
export const DEFAULT_RECONCILE_MAX_JOBS = 1_000;
const MAX_RECONCILE_PAGE_SIZE = 1_000;
const MAX_RECONCILE_JOBS = 10_000;

function bounded(
  value: number | undefined,
  fallback: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.floor(value), 1), max);
}

// Cabecera de `Error.stack`: `Nombre: mensaje`, `Nombre [CODIGO]: mensaje` o `Nombre`.
const STACK_HEADER = /^([A-Za-z_$][\w$.]{0,63})(?: \[[\w-]+\])?(?:: |\r?\n|$)/;

/**
 * Nombre del error de la última traza que guardó BullMQ (`updateStacktrace`
 * añade al final). Solo se acepta si parece un tipo de error (`...Error`,
 * `...Exception`) o si le sigue el `failedReason` del job: un stack
 * manipulado o un mensaje suelto no se toma por nombre. Nunca se devuelve
 * otra parte del stack.
 */
function storedErrorName(
  stacktrace: unknown,
  failedReason: string,
): string | undefined {
  const last: unknown = Array.isArray(stacktrace)
    ? stacktrace[stacktrace.length - 1]
    : undefined;
  if (typeof last !== 'string') return undefined;
  const header = STACK_HEADER.exec(last);
  if (!header) return undefined;
  const name = header[1];
  const matchesReason =
    failedReason !== '' && last.startsWith(failedReason, header[0].length);
  return /(?:Error|Exception)$/.test(name) || matchesReason ? name : undefined;
}

/**
 * Error equivalente al que guardó BullMQ: mensaje de `failedReason` y nombre
 * de la última traza (`Error` si no se puede determinar). Sin stack original;
 * `sanitizeError` valida el nombre y redacta el mensaje.
 */
function storedFailure(
  job: Pick<Job, 'failedReason'> & Partial<Pick<Job, 'stacktrace'>>,
): Error {
  const reason = typeof job.failedReason === 'string' ? job.failedReason : '';
  const error = new Error(reason);
  const name = storedErrorName(job.stacktrace, reason);
  if (name !== undefined) error.name = name;
  return error;
}

/**
 * Operación de la DLQ de una cola: mover fallos definitivos, conciliar,
 * listar, reprocesar y descartar.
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
    if (!options.knownFailed && !isFinalFailure(job, error)) {
      return Promise.resolve('not-final');
    }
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

  /**
   * Conciliación (BE-01-FIX-03): recorre `failed` de la cola original (del
   * más reciente al más antiguo, orden de `getFailed`) y mueve a la DLQ los
   * jobs sin entrada `dl-<id>`, reutilizando `moveToDeadLetter`
   * (idempotente). Cubre los fallos definitivos que no llegaron a la DLQ por
   * el listener `failed` del Worker: caída del proceso entre `moveToFailed` y
   * el alta, error al escribir en la DLQ, `failed` que no se emitió o un
   * Worker sin `DeadLetterProcessor`.
   *
   * Paginado y acotado (`pageSize`, `maxJobs`). Si entran fallos nuevos
   * durante el barrido las páginas se desplazan: un job puede verse dos
   * veces (inocuo: `duplicate`) o quedar para el siguiente barrido. Un error
   * al escribir un job no corta el barrido: se cuenta en `errors`. Rechaza si
   * la DLQ no es la de `source`.
   */
  async reconcile(
    source: FailedJobSource,
    options: ReconcileOptions = {},
  ): Promise<ReconcileReport> {
    if (this.dlq.name !== `${source.name}${DEAD_LETTER_SUFFIX}`) {
      throw new Error('La DLQ no corresponde a la cola conciliada');
    }
    const pageSize = bounded(
      options.pageSize,
      DEFAULT_RECONCILE_PAGE_SIZE,
      MAX_RECONCILE_PAGE_SIZE,
    );
    const maxJobs = bounded(
      options.maxJobs,
      DEFAULT_RECONCILE_MAX_JOBS,
      MAX_RECONCILE_JOBS,
    );
    const report = {
      scanned: 0,
      moved: 0,
      duplicate: 0,
      skipped: 0,
      errors: 0,
    };

    for (let start = 0; start < maxJobs; start += pageSize) {
      const end = Math.min(start + pageSize, maxJobs) - 1;
      const page: (Job | undefined)[] = await source.getFailed(start, end);
      for (const job of page) {
        report.scanned += 1;
        if (!job || job.queueName !== source.name) {
          report.skipped += 1;
          continue;
        }
        try {
          const outcome = await this.moveToDeadLetter(job, storedFailure(job), {
            now: options.now,
            knownFailed: true,
          });
          if (outcome === 'moved') report.moved += 1;
          else if (outcome === 'duplicate') report.duplicate += 1;
          else report.skipped += 1;
        } catch {
          report.errors += 1;
        }
      }
      if (page.length < end - start + 1) break;
    }
    return report;
  }

  async list(limit = 50): Promise<DeadLetterPayload[]> {
    const jobs = await this.dlq.getWaiting(0, Math.max(limit, 1) - 1);
    return jobs.map((j) => j.data as DeadLetterPayload);
  }

  /**
   * Reencola el job en su cola original con un id nuevo (intentos desde cero)
   * y lo quita de la DLQ. Los datos se reencolan intactos: el sobre conserva
   * el `requestId` original. Devuelve el id del job nuevo.
   *
   * Idempotente ante una caída entre pasos; basta con repetir la llamada:
   * 1. `add` con id determinista (`replayJobId`): repetido, BullMQ no crea
   *    otro job mientras exista el primero (en cualquier estado).
   * 2. Se anota `replayedJobId` en la entrada: a partir de aquí la repetición
   *    no vuelve a encolar aunque el reintento ya terminara y se borrara.
   * 3. Se retira el original de `failed` (la conciliación no recrea `dl-<id>`).
   * 4. Se quita la entrada de la DLQ.
   *
   * Límite: si cae justo entre 1 y 2 y, antes de repetir, el reintento
   * termina y `removeOnComplete` lo borra, se volvería a encolar.
   */
  async replay(
    originalJobId: string,
    target: DeadLetterSourceQueue,
  ): Promise<string> {
    const dlJob = await this.dlq.getJob(deadLetterJobId(originalJobId));
    if (!dlJob) {
      throw new Error('El job no está en la DLQ');
    }
    const payload = dlJob.data as DeadLetterPayload;
    if (payload.originalQueue !== target.name) {
      throw new Error('La cola destino no coincide con la cola original');
    }
    let jobId = payload.replayedJobId;
    if (jobId === undefined) {
      jobId = replayJobId(payload);
      await target.add(payload.name, payload.data, { jobId });
      await dlJob.updateData({ ...payload, replayedJobId: jobId });
    }
    await removeFailedOriginal(target, originalJobId);
    await dlJob.remove();
    return jobId;
  }

  /**
   * Descarta definitivamente un job de la DLQ y retira el original de
   * `failed` de `source` (mismo motivo que en `replay`). Rechaza si `source`
   * no es la cola de esta DLQ.
   */
  async discard(
    originalJobId: string,
    source: DeadLetterSourceQueue,
  ): Promise<boolean> {
    if (this.dlq.name !== `${source.name}${DEAD_LETTER_SUFFIX}`) {
      throw new Error('La DLQ no corresponde a la cola indicada');
    }
    const dlJob = await this.dlq.getJob(deadLetterJobId(originalJobId));
    if (!dlJob) return false;
    await removeFailedOriginal(source, originalJobId);
    await dlJob.remove();
    return true;
  }
}

/** Quita el job original solo si sigue en `failed` (no toca jobs vivos). */
async function removeFailedOriginal(
  source: DeadLetterSourceQueue,
  originalJobId: string,
): Promise<void> {
  const original = (await source.getJob(originalJobId)) as Job | undefined;
  if (original && (await original.isFailed())) {
    await original.remove();
  }
}
