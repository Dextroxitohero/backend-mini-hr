import { InjectQueue, OnWorkerEvent } from '@nestjs/bullmq';
import type { Job, Queue } from 'bullmq';
import { ContextualProcessor } from './contextual-processor';
import { DeadLetterQueue, isFinalFailure } from './dead-letter';
import type { DeadLetterOutcome } from './dead-letter';
import { runInJobContext } from './job-context';
import { deadLetterQueueName } from './job-policy';
import { sanitizeError } from './sanitize';

type DlqQueue = Pick<Queue, 'add' | 'getJob' | 'getWaiting' | 'name'>;

/** Resultado del listener `failed`; `error` = no se pudo escribir en la DLQ. */
export type FailedEventOutcome = DeadLetterOutcome | 'error';

/** Inyecta la DLQ (`<cola>.dlq`) registrada por `QueueModule.registerQueue`. */
export function InjectDeadLetterQueue(queueName: string): ParameterDecorator {
  return InjectQueue(deadLetterQueueName(queueName));
}

/**
 * Processor base del Worker con paso automático a la DLQ (BE-01-FIX-02).
 *
 * Extiende `ContextualProcessor` (contexto `requestId`/`tenantId` en logs) y
 * escucha el evento `failed` del Worker: cuando el fallo es definitivo
 * (intentos agotados o `UnrecoverableError`) mueve el job a `<cola>.dlq` con
 * `requestId`, cola, intento y motivo saneado. No hace falta llamar a
 * `handleFailed` a mano. Idempotente ante notificaciones repetidas o
 * concurrentes (ver `DeadLetterQueue.moveToDeadLetter`). El listener nunca
 * rechaza: un fallo al escribir en la DLQ se registra (saneado) y el job
 * sigue en `failed` de la cola original para su revisión.
 *
 * ```ts
 * @Processor('email')
 * export class EmailProcessor extends DeadLetterProcessor<EmailPayload> {
 *   constructor(@InjectDeadLetterQueue('email') dlq: Queue) { super(dlq); }
 *   protected async handle(payload: EmailPayload) { ... }
 * }
 * ```
 */
export abstract class DeadLetterProcessor<
  T = unknown,
  R = unknown,
> extends ContextualProcessor<T, R> {
  protected readonly deadLetter: DeadLetterQueue;

  constructor(dlq: DlqQueue | DeadLetterQueue) {
    super();
    this.deadLetter =
      dlq instanceof DeadLetterQueue ? dlq : new DeadLetterQueue(dlq);
  }

  /** Reloj inyectable para pruebas. */
  protected now(): Date {
    return new Date();
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job | undefined,
    error: unknown,
  ): Promise<FailedEventOutcome> {
    if (!job) return 'ignored';
    // Fallo con reintentos pendientes: no se restaura contexto ni se registra
    // nada (ya lo hizo `process`).
    if (!isFinalFailure(job, error)) return 'not-final';

    return runInJobContext(
      job,
      async (_payload, context): Promise<FailedEventOutcome> => {
        const fields = {
          queue: job.queueName,
          jobId: job.id,
          jobName: job.name,
          attemptsMade: job.attemptsMade,
          maxAttempts: job.opts?.attempts,
          deadLetterQueue: this.deadLetter.name,
        };
        try {
          const outcome = await this.deadLetter.moveToDeadLetter(job, error, {
            now: this.now(),
            context,
          });
          if (outcome === 'moved') {
            this.logger.warn({
              msg: 'Job movido a la DLQ',
              ...fields,
              ...sanitizeError(error),
            });
          } else if (outcome === 'duplicate') {
            this.logger.log({
              msg: 'Job ya presente en la DLQ; notificación repetida ignorada',
              ...fields,
            });
          }
          return outcome;
        } catch (dlqError) {
          const { errorName, failedReason } = sanitizeError(dlqError);
          this.logger.error({
            msg: 'No se pudo mover el job a la DLQ',
            ...fields,
            dlqErrorName: errorName,
            dlqFailedReason: failedReason,
          });
          return 'error';
        }
      },
      { logger: this.logger },
    );
  }
}
