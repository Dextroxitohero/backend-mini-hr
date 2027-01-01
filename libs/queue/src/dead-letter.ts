import { formatInstant, isValidRequestId } from '@app/common';
import { UnrecoverableError } from 'bullmq';
import type { Job, JobsOptions, Queue } from 'bullmq';
import {
  contextOfJob,
  isOtherVersionEnvelope,
  restoreJobContext,
  wrapJobData,
} from './job-context';
import type { JobContext } from './job-context';
import { sanitizeError } from './sanitize';

export { MAX_FAILED_REASON_LENGTH } from './sanitize';

export interface DeadLetterPayload {
  readonly originalQueue: string;
  readonly originalJobId: string;
  readonly name: string;
  /**
   * Datos originales (sobre incluido), para `replay`. Intactos salvo que la
   * cola defina `DeadLetterQueueOptions.sanitizeData`.
   */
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
  Partial<Pick<Job, 'finishedOn' | 'timestamp'>>;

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
 * se restaura de `job.data` (validado con §4, nunca de datos sin sobre) y, si
 * no trae un `requestId` válido, es el mismo que tuvo en sus intentos.
 */
export function buildDeadLetter(
  job: FailedJob,
  error: unknown,
  now: Date = new Date(),
  context: JobContext = contextOfJob(job),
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

export interface DeadLetterQueueOptions {
  /**
   * Quita de los datos del job (sobre incluido) lo que no debe guardarse en la
   * DLQ. Se aplica en todas las vías: evento `failed` y conciliación, que
   * además lo quita del job original. Debe devolver el mismo objeto si no hay
   * nada que quitar.
   */
  readonly sanitizeData?: (data: unknown) => unknown;
  /**
   * Cuánto se conserva un fallo, en ms desde que falló. Vencido el plazo,
   * `purgeExpired` quita su entrada y la conciliación quita el job original en
   * vez de volver a copiarlo. Sin ella, las entradas no caducan.
   */
  readonly retentionMs?: number;
}

export type DlqQueue = Pick<
  Queue,
  'add' | 'clean' | 'getJob' | 'getWaiting' | 'name'
>;
/** Cola original para `replay`/`discard`: reencolar y retirar el original. */
export type DeadLetterSourceQueue = Pick<Queue, 'add' | 'getJob' | 'name'>;
/** Cola original vista por la conciliación: solo se leen sus `failed`. */
export type FailedJobSource = Pick<
  Queue,
  'getFailed' | 'getFailedCount' | 'name'
>;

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
  /** Jobs sin id, de otra cola o con la retención de la DLQ vencida. */
  readonly skipped: number;
  /**
   * Jobs que no se pudieron escribir en la DLQ o limpiar. Se repiten en el siguiente
   * barrido (recientes) o en la siguiente vuelta (antiguos).
   */
  readonly errors: number;
}

/**
 * Avance de la vuelta por los `failed` antiguos: `finishedOn` (ms) del último
 * job examinado, o `null` si toca empezar una vuelta nueva.
 */
export type ReconcileCursor = number | null;

/** Resultado de un tramo de `failed` antiguos. */
export interface OlderReconcileResult {
  readonly report: ReconcileReport;
  /** Cursor para el siguiente tramo. */
  readonly cursor: ReconcileCursor;
}

type MutableReport = { -readonly [K in keyof ReconcileReport]: number };

function emptyReport(): MutableReport {
  return { scanned: 0, moved: 0, duplicate: 0, skipped: 0, errors: 0 };
}

function reconcileLimits(options: ReconcileOptions) {
  return {
    pageSize: bounded(
      options.pageSize,
      DEFAULT_RECONCILE_PAGE_SIZE,
      MAX_RECONCILE_PAGE_SIZE,
    ),
    maxJobs: bounded(
      options.maxJobs,
      DEFAULT_RECONCILE_MAX_JOBS,
      MAX_RECONCILE_JOBS,
    ),
  };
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

  constructor(
    private readonly dlq: DlqQueue,
    private readonly options: DeadLetterQueueOptions = {},
  ) {
    const { retentionMs } = options;
    // Con 0 o un valor no válido se purgaría todo, o nada.
    if (
      retentionMs !== undefined &&
      !(Number.isSafeInteger(retentionMs) && retentionMs > 0)
    ) {
      throw new Error('retentionMs debe ser un entero positivo');
    }
  }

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
      const built = buildDeadLetter(job, error, options.now, options.context);
      const { sanitizeData, retentionMs } = this.options;
      const payload = sanitizeData
        ? { ...built, data: sanitizeData(built.data) }
        : built;
      await this.dlq.add(payload.name, payload, {
        ...DEAD_LETTER_JOB_OPTIONS,
        jobId: dlId,
        // `purgeExpired` cuenta desde el fallo, no desde esta copia.
        ...(retentionMs !== undefined && { timestamp: finishedOnOf(job) }),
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
   *
   * Solo examina los `maxJobs` más recientes; para el resto, ver
   * `reconcileOlder`.
   */
  async reconcile(
    source: FailedJobSource,
    options: ReconcileOptions = {},
  ): Promise<ReconcileReport> {
    this.assertSource(source);
    const { pageSize, maxJobs } = reconcileLimits(options);
    const report = emptyReport();
    // El final lo marca el total, no una página corta: `getFailed` omite los
    // ids cuyo job ya no existe.
    const end = Math.min(maxJobs, await source.getFailedCount());
    for (let start = 0; start < end; start += pageSize) {
      const last = Math.min(start + pageSize, maxJobs) - 1;
      for (const job of await source.getFailed(start, last)) {
        await this.reconcileJob(source, job, report, options.now);
      }
    }
    return report;
  }

  /**
   * Un tramo de los `failed` que `reconcile` no alcanza: los que van detrás
   * de los `maxJobs` más recientes (BE-01-FIX-05). Cada llamada sigue donde
   * acabó la anterior (`cursor`) hacia el más antiguo y, al llegar al final,
   * devuelve `null`: la siguiente empieza otra vuelta.
   *
   * El cursor es una fecha (`finishedOn`, el orden real de `failed`), no una
   * posición: no le afectan los fallos nuevos, los que borra `removeOnFail` ni
   * los que retira `replay`/`discard` entre tramos.
   *
   * Garantía: con F jobs en `failed`, una vuelta termina en ceil(F / maxJobs)
   * tramos como mucho (cada uno examina al menos `maxJobs` más antiguos que el
   * cursor, o llega al final) y examina todos los que ya eran antiguos cuando
   * empezó. Un job que pase a ser antiguo a mitad de vuelta, o que se escape
   * porque se retiran otros durante la lectura del tramo, se examina en la
   * siguiente: 2 x ceil(F / maxJobs) tramos en el peor caso.
   *
   * Coste por tramo: `maxJobs` lecturas de job y de su entrada en la DLQ, más
   * ~log2(F) lecturas sueltas para situar el cursor. Se pasa de `maxJobs` solo
   * para no partir un grupo con el mismo `finishedOn`. Con F <= maxJobs solo
   * lee el total.
   */
  async reconcileOlder(
    source: FailedJobSource,
    cursor: ReconcileCursor,
    options: ReconcileOptions = {},
  ): Promise<OlderReconcileResult> {
    this.assertSource(source);
    const { pageSize, maxJobs } = reconcileLimits(options);
    const report = emptyReport();
    const total = await source.getFailedCount();
    const first =
      cursor === null
        ? maxJobs
        : await firstOlderThan(source, cursor, maxJobs, total, pageSize);

    let reached = cursor;
    let examined = 0;
    for (let start = first; start < total; start += pageSize) {
      for (const job of await source.getFailed(start, start + pageSize - 1)) {
        const at = finishedOnOf(job);
        const older = at !== undefined && (reached === null || at < reached);
        if (older && examined >= maxJobs) return { report, cursor: reached };
        await this.reconcileJob(source, job, report, options.now);
        // Lo ya visto (el cursor quedó atrás) no gasta el cupo: así cada tramo
        // avanza siempre.
        if (at === undefined || cursor === null || at < cursor) examined += 1;
        if (older) reached = at;
      }
    }
    return { report, cursor: null };
  }

  /**
   * Quita las entradas cuyo fallo es anterior a `retentionMs` y devuelve
   * cuántas. No hace nada sin esa opción. Lo llama cada barrido de
   * `QueueDeadLetterReconciler`.
   */
  async purgeExpired(): Promise<number> {
    const { retentionMs } = this.options;
    if (retentionMs === undefined) return 0;
    // 0: sin límite; BullMQ lo hace por lotes. Las entradas nunca salen de `wait`.
    return (await this.dlq.clean(retentionMs, 0, 'wait')).length;
  }

  private isExpired(job: Job): boolean {
    const { retentionMs } = this.options;
    const failedAt = finishedOnOf(job);
    return (
      retentionMs !== undefined &&
      failedAt !== undefined &&
      failedAt <= Date.now() - retentionMs
    );
  }

  private assertSource(source: FailedJobSource): void {
    if (this.dlq.name !== `${source.name}${DEAD_LETTER_SUFFIX}`) {
      throw new Error('La DLQ no corresponde a la cola conciliada');
    }
  }

  private async reconcileJob(
    source: FailedJobSource,
    job: Job | undefined,
    report: MutableReport,
    now: Date | undefined,
  ): Promise<void> {
    report.scanned += 1;
    if (!job || job.queueName !== source.name) {
      report.skipped += 1;
      return;
    }
    if (this.isExpired(job)) {
      // Copiarlo otra vez a la DLQ alargaría el plazo.
      try {
        await removeIfFailed(job);
        report.skipped += 1;
      } catch {
        report.errors += 1;
      }
      return;
    }
    try {
      const outcome = await this.moveToDeadLetter(job, storedFailure(job), {
        now,
        knownFailed: true,
      });
      if (outcome === 'moved') report.moved += 1;
      else if (outcome === 'duplicate') report.duplicate += 1;
      else report.skipped += 1;
    } catch {
      report.errors += 1;
    }
    try {
      await this.sanitizeOriginal(job);
    } catch {
      report.errors += 1;
    }
  }

  /**
   * Quita del job fallido lo que no debe conservarse, esté o no ya en la DLQ:
   * si el Worker cayó antes de hacerlo, esta es la vía que lo repara.
   */
  private async sanitizeOriginal(job: Job): Promise<void> {
    const { sanitizeData } = this.options;
    if (!sanitizeData) return;
    const original = job.data as unknown;
    const data = sanitizeData(original);
    if (data !== original) await job.updateData(data);
  }

  async list(limit = 50): Promise<DeadLetterPayload[]> {
    const jobs = await this.dlq.getWaiting(0, Math.max(limit, 1) - 1);
    return jobs.map((j) => j.data as DeadLetterPayload);
  }

  /**
   * Reencola el job en su cola original con un id nuevo (intentos desde cero)
   * y lo quita de la DLQ. Los datos se reencolan intactos: el sobre conserva
   * el `requestId` original. Si no traían uno válido, llevan el de la entrada.
   * Un sobre de otra versión no se toca.
   * Devuelve el id del job nuevo.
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
      await target.add(payload.name, correlatedData(payload), { jobId });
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

/**
 * Datos para reencolar una entrada. El job nuevo tiene otro id, así que un
 * `requestId` generado solo se conserva si viaja en el sobre.
 */
function correlatedData({ data, requestId }: DeadLetterPayload): unknown {
  // Lleva su propio contexto; envolverlo lo ocultaría, tenant incluido.
  if (isOtherVersionEnvelope(data)) return data;
  const { context, payload, issue } = restoreJobContext(data);
  // Una entrada antigua o manipulada puede no traer uno válido.
  if (!issue || !isValidRequestId(requestId)) return data;
  return wrapJobData(payload, { requestId, tenantId: context.tenantId });
}

function finishedOnOf(
  job: Partial<Pick<Job, 'finishedOn'>> | undefined,
): number | undefined {
  return typeof job?.finishedOn === 'number' ? job.finishedOn : undefined;
}

/**
 * Primera posición de `failed` en [from, total) anterior a `cursor`, por
 * búsqueda binaria (`failed` va de más a menos reciente por `finishedOn`). Si
 * no puede leer una fecha, retrocede: como mucho se repiten jobs ya vistos.
 */
async function firstOlderThan(
  source: FailedJobSource,
  cursor: number,
  from: number,
  total: number,
  pageSize: number,
): Promise<number> {
  let low = from;
  let high = total;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    let jobs = await source.getFailed(middle, middle);
    if (jobs.length === 0) {
      // Id sin job: sirve el siguiente que exista.
      jobs = await source.getFailed(middle, middle + pageSize - 1);
    }
    const at = finishedOnOf(jobs[0]);
    if (at !== undefined && at >= cursor) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Quita el job original solo si sigue en `failed` (no toca jobs vivos). */
async function removeFailedOriginal(
  source: DeadLetterSourceQueue,
  originalJobId: string,
): Promise<void> {
  await removeIfFailed((await source.getJob(originalJobId)) as Job | undefined);
}

async function removeIfFailed(job: Job | undefined): Promise<void> {
  if (job && (await job.isFailed())) await job.remove();
}
