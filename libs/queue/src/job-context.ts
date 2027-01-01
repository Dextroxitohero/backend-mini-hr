import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import { RequestContext, isValidRequestId } from '@app/common';
import type { Job, JobsOptions, Queue } from 'bullmq';

/**
 * Contexto de correlación que viaja con cada job (contracts/API.md §4).
 * - `requestId`: el `X-Request-Id` ya normalizado del request que encoló.
 * - `tenantId`: tenant del contexto de servidor; `null` hasta 03-tenants.
 *   Nunca se toma de cabeceras ni de datos del cliente.
 */
export interface JobContext {
  readonly requestId: string;
  readonly tenantId: string | null;
}

/** Versión del sobre; permite evolucionar `meta` sin ambigüedad. */
export const JOB_ENVELOPE_VERSION = 1;

/**
 * Sobre de los datos de un job: metadatos de correlación separados del
 * payload de negocio, para que un campo `requestId` del payload (dato de
 * usuario) nunca se confunda con la correlación.
 */
export interface JobEnvelope<T = unknown> {
  readonly v: typeof JOB_ENVELOPE_VERSION;
  readonly meta: JobContext;
  readonly payload: T;
}

/** Por qué el contexto de un job no venía completo y se generó un requestId. */
export type RequestIdIssue = 'missing' | 'invalid';

export interface JobContextDeps {
  readonly logger?: Pick<LoggerService, 'log' | 'warn'>;
  readonly generateId?: () => string;
}

const defaultLogger = new Logger('JobContext');

// Mismo juego de caracteres seguro que §4: el id del tenant se registra en
// logs y no debe permitir inyección de líneas ni valores arbitrarios.
const TENANT_ID_FORMAT = /^[A-Za-z0-9._-]{1,128}$/;

function normalizeTenantId(value: unknown): string | null {
  return typeof value === 'string' && TENANT_ID_FORMAT.test(value)
    ? value
    : null;
}

function issueFor(value: unknown): RequestIdIssue {
  return value === undefined || value === null || value === ''
    ? 'missing'
    : 'invalid';
}

/**
 * Contexto a adjuntar al encolar, tomado del request en curso
 * (`RequestContext`). Si no hay contexto o su `requestId` no cumple §4, genera
 * uno nuevo y lo registra (sin escribir el valor inválido en el log).
 */
export function captureJobContext(deps: JobContextDeps = {}): JobContext {
  const store = RequestContext.current();
  const tenantId = normalizeTenantId(store?.tenantId);
  if (store && isValidRequestId(store.requestId)) {
    return { requestId: store.requestId, tenantId };
  }
  const context: JobContext = {
    requestId: (deps.generateId ?? randomUUID)(),
    tenantId,
  };
  RequestContext.run(context, () => {
    (deps.logger ?? defaultLogger).log({
      msg: 'Job encolado sin requestId válido en el contexto; se generó uno nuevo',
      reason: issueFor(store?.requestId),
    });
  });
  return context;
}

export function wrapJobData<T>(
  payload: T,
  context: JobContext,
): JobEnvelope<T> {
  return {
    v: JOB_ENVELOPE_VERSION,
    meta: { requestId: context.requestId, tenantId: context.tenantId },
    payload,
  };
}

export function isJobEnvelope(data: unknown): data is JobEnvelope {
  if (data === null || typeof data !== 'object') return false;
  const candidate = data as Record<string, unknown>;
  return (
    candidate.v === JOB_ENVELOPE_VERSION &&
    candidate.meta !== null &&
    typeof candidate.meta === 'object' &&
    'payload' in candidate
  );
}

/**
 * ¿Parece un sobre de otra versión (p. ej. en un despliegue gradual)? Basta con
 * `v` numérico y `meta`: el resto puede haber cambiado. No sirve para leerlo,
 * solo para no envolverlo otra vez.
 */
export function isOtherVersionEnvelope(data: unknown): boolean {
  if (data === null || typeof data !== 'object') return false;
  const { v, meta } = data as Record<string, unknown>;
  return (
    typeof v === 'number' &&
    v !== JOB_ENVELOPE_VERSION &&
    meta !== null &&
    typeof meta === 'object'
  );
}

export interface RestoredJob<T> {
  readonly context: JobContext;
  readonly payload: T;
  /** Presente si el `requestId` se generó en el Worker. */
  readonly issue?: RequestIdIssue;
}

/**
 * Extrae contexto y payload de los datos de un job. Valida el `requestId` con
 * el formato §4 y el `tenantId` con el mismo juego de caracteres; si no
 * cumplen, genera un `requestId` nuevo y usa `tenantId: null`. Datos sin
 * sobre (productor que no usó `JobProducer`) se tratan como payload completo:
 * nada de su contenido se usa como contexto.
 */
export function restoreJobContext<T = unknown>(
  data: unknown,
  generateId: () => string = randomUUID,
): RestoredJob<T> {
  if (!isJobEnvelope(data)) {
    return {
      context: { requestId: generateId(), tenantId: null },
      payload: data as T,
      issue: 'missing',
    };
  }
  const meta = data.meta as unknown as Record<string, unknown>;
  const tenantId = normalizeTenantId(meta.tenantId);
  if (isValidRequestId(meta.requestId)) {
    return {
      context: { requestId: meta.requestId, tenantId },
      payload: data.payload as T,
    };
  }
  return {
    context: { requestId: generateId(), tenantId },
    payload: data.payload as T,
    issue: issueFor(meta.requestId),
  };
}

export type ContextJob = Pick<Job, 'id' | 'name' | 'queueName' | 'data'> &
  Partial<Pick<Job, 'timestamp'>>;

/**
 * `requestId` de un job que no trae uno válido: un UUID derivado de su cola, su
 * id y su fecha de alta. Así, todos sus intentos, sus eventos y su entrada en la
 * DLQ comparten el mismo sin escribir nada en Redis. No depende de los datos del
 * job ni del valor rechazado. Sin id no hay de qué derivarlo: uno aleatorio.
 */
export function generatedRequestId(
  job: Pick<ContextJob, 'id' | 'queueName' | 'timestamp'>,
): string {
  if (job.id === undefined || job.id === null) return randomUUID();
  const bytes = createHash('sha256')
    .update(JSON.stringify([job.queueName, job.id, job.timestamp ?? null]))
    .digest()
    .subarray(0, 16);
  // UUID v8 (RFC 9562): contenido propio, con la versión y la variante estándar.
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** Contexto de un job, el mismo en todos sus intentos y eventos. */
export function contextOfJob(
  job: Pick<ContextJob, 'id' | 'queueName' | 'timestamp' | 'data'>,
): JobContext {
  return restoreJobContext(job.data, () => generatedRequestId(job)).context;
}

/**
 * Ejecuta `fn` dentro del contexto restaurado del job (AsyncLocalStorage):
 * todo log JSON emitido dentro (también en errores) lleva `requestId` y
 * `tenantId`. Componible: lo usan `ContextualProcessor` y cualquier listener
 * de eventos del Worker (p. ej. el paso a DLQ).
 */
export function runInJobContext<T, R>(
  job: ContextJob,
  fn: (payload: T, context: JobContext) => R,
  deps: JobContextDeps = {},
): R {
  const restored = restoreJobContext<T>(
    job.data,
    deps.generateId ?? (() => generatedRequestId(job)),
  );
  return RequestContext.run(restored.context, () => {
    if (restored.issue) {
      (deps.logger ?? defaultLogger).warn({
        msg: 'Job sin requestId válido; se generó uno nuevo',
        reason: restored.issue,
        queue: job.queueName,
        jobId: job.id,
        jobName: job.name,
      });
    }
    return fn(restored.payload, restored.context);
  });
}

type ProducerQueue = Pick<Queue, 'add' | 'name'>;

/**
 * Productor de jobs: envuelve el payload con el contexto del request actual.
 * Todo encolado de dominio debe pasar por aquí (no `queue.add` directo).
 */
export class JobProducer<T = unknown> {
  constructor(
    private readonly queue: ProducerQueue,
    private readonly deps: JobContextDeps = {},
  ) {}

  /** `opts` puede depender del contexto que viaja en el sobre (p. ej. `jobId`). */
  enqueue(
    name: string,
    payload: T,
    opts?: JobsOptions | ((context: JobContext) => JobsOptions),
  ): Promise<Job> {
    const context = captureJobContext(this.deps);
    return this.queue.add(
      name,
      wrapJobData(payload, context),
      typeof opts === 'function' ? opts(context) : opts,
    );
  }
}
