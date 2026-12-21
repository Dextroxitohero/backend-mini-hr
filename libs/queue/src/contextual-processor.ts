import { Logger } from '@nestjs/common';
import { WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { MAX_FAILED_REASON_LENGTH } from './dead-letter';
import { runInJobContext } from './job-context';
import type { JobContext } from './job-context';

/** Mensaje de error apto para log: truncado y sin stack trace. */
export function sanitizeErrorMessage(error: unknown): {
  errorName: string;
  failedReason: string;
} {
  const err = error instanceof Error ? error : new Error(String(error));
  const message = err.message ?? '';
  return {
    errorName: err.name,
    failedReason:
      message.length > MAX_FAILED_REASON_LENGTH
        ? `${message.slice(0, MAX_FAILED_REASON_LENGTH)}…`
        : message,
  };
}

/**
 * Processor base del Worker (BullMQ `@Processor`): restaura el contexto de
 * correlación del job (`requestId`/`tenantId`) antes de `handle`, de modo que
 * todos los logs JSON del job (incluido el de error) lo lleven.
 *
 * Las subclases implementan `handle` con el payload de negocio ya separado
 * del sobre. El paso automático a la DLQ no vive aquí (BE-01-FIX-02): puede
 * extender esta clase y usar `runInJobContext` en su listener de `failed`.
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
            ...sanitizeErrorMessage(error),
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
