import type { DefaultJobOptions } from 'bullmq';

/** Intentos totales por job (1 ejecución + 4 reintentos). */
export const DEFAULT_ATTEMPTS = 5;
/** Retraso base del backoff exponencial: 2 s, 4 s, 8 s, 16 s. */
export const DEFAULT_BACKOFF_DELAY_MS = 2_000;

const DAY_S = 86_400;

/**
 * Política por defecto de todas las colas (BE-01-010).
 * - Reintentos con backoff exponencial.
 * - Completados: se conservan 1 día (máx. 1000) para diagnóstico.
 * - Fallidos: se conservan 14 días en la cola original; el registro durable
 *   del fallo definitivo es la DLQ (`<cola>.dlq`).
 */
export const DEFAULT_JOB_OPTIONS: DefaultJobOptions = Object.freeze({
  attempts: DEFAULT_ATTEMPTS,
  backoff: { type: 'exponential', delay: DEFAULT_BACKOFF_DELAY_MS },
  removeOnComplete: { age: DAY_S, count: 1_000 },
  removeOnFail: { age: 14 * DAY_S },
});

/**
 * Retrasos (ms) entre intentos para backoff exponencial de BullMQ:
 * delay * 2^(n-1) para el reintento n. Útil para documentar y probar la política.
 */
export function exponentialRetryDelays(
  attempts: number,
  baseDelayMs: number,
): number[] {
  return Array.from(
    { length: Math.max(attempts - 1, 0) },
    (_, i) => baseDelayMs * 2 ** i,
  );
}

const QUEUE_NAME = /^[a-z][a-z0-9-]*$/;

/** Nombre de cola: kebab-case en minúsculas (sin `:` ni `.`, reservados). */
export function assertQueueName(name: string): string {
  if (!QUEUE_NAME.test(name)) {
    throw new Error(
      'El nombre de cola debe ser kebab-case en minúsculas (p. ej. "email")',
    );
  }
  return name;
}

/** Nombre de la DLQ de una cola. */
export function deadLetterQueueName(queueName: string): string {
  return `${assertQueueName(queueName)}.dlq`;
}
