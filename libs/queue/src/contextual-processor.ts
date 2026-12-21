import { Logger } from '@nestjs/common';
import { WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { runInJobContext } from './job-context';
import type { JobContext } from './job-context';
import { sanitizeError } from './sanitize';
import type { SanitizedError } from './sanitize';

/**
 * Mensaje de error apto para log: sin credenciales, truncado y sin stack
 * trace. Alias de `sanitizeError` (mismo saneado que la DLQ).
 */
export function sanitizeErrorMessage(error: unknown): SanitizedError {
  return sanitizeError(error);
}

/**
 * Processor base del Worker (BullMQ `@Processor`): restaura el contexto de
 * correlación del job (`requestId`/`tenantId`) antes de `handle`, de modo que
 * todos los logs JSON del job (incluido el de error) lleven ese contexto.
 *
 * Las subclases implementan `handle` con el payload de negocio ya separado
 * del sobre. Para el paso automático a la DLQ al agotar intentos, extender
 * `DeadLetterProcessor` (BE-01-FIX-02).
 */
export abstract class ContextualProcessor<
  T = unknown,
  R = unknown,
> extends WorkerHost {
  protected readonly logger = new Logger(this.constructor.name);

  async process(job: Job): Promise<R> {
    return runInJobContext<T, Promise<R>>(
      job,
      async (payload, context) => {
        try {
          return await this.handle(payload, job, context);
        } catch (error) {
          this.logger.error({
            msg: 'Job fallido',
            queue: job.queueName,
            jobId: job.id,
            jobName: job.name,
            attemptsMade: job.attemptsMade,
            maxAttempts: job.opts?.attempts,
            ...sanitizeError(error),
          });
          throw error;
        }
      },
      { logger: this.logger },
    );
  }

  protected abstract handle(
    payload: T,
    job: Job,
    context: JobContext,
  ): Promise<R>;
}
