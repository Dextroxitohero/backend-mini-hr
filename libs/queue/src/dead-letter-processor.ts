import { InjectQueue, OnWorkerEvent } from '@nestjs/bullmq';
import { RequestContext } from '@app/common';
import type { Job } from 'bullmq';
import { ContextualProcessor } from './contextual-processor';
import { DeadLetterQueue, isFinalFailure } from './dead-letter';
import type { DeadLetterOutcome, DlqQueue } from './dead-letter';
import { contextOfJob, runInJobContext } from './job-context';
import type { JobContext } from './job-context';
import { deadLetterQueueName } from './job-policy';
import { sanitizeError } from './sanitize';

/** Resultado del listener `failed`; `error` = no se pudo escribir en la DLQ. */
export type FailedEventOutcome = DeadLetterOutcome | 'error';

/** Inyecta la DLQ (`<cola>.dlq`) registrada por `QueueModule.registerQueue`. */
export function InjectDeadLetterQueue(queueName: string): ParameterDecorator {
  return InjectQueue(deadLetterQueueName(queueName));
}

/**
 * Processor base del Worker con paso automático a la DLQ (BE-01-FIX-02/03).
 *
 * Extiende `ContextualProcessor` (contexto `requestId`/`tenantId` en logs) y
 * escucha el evento `failed` del Worker. Cuando el fallo es definitivo mueve
 * el job a `<cola>.dlq` con `requestId`, cola, intento y motivo saneado, sin
 * llamar a `handleFailed` a mano. Idempotente ante notificaciones repetidas o
 * concurrentes (ver `DeadLetterQueue.moveToDeadLetter`). El listener nunca
 * rechaza: un fallo al escribir en la DLQ se registra (saneado) y el job
 * sigue en `failed` de la cola original.
 *
 * Qué cubre cada vía (BullMQ 6.7.15):
 * - Listener `failed` (esta clase): todo fallo definitivo que pasa por
 *   `Worker.handleFailed` → `moveToFailed` → `emit('failed')`. La decisión
 *   es la de BullMQ (`finishedOn` fijado por `moveToFailed`, ver
 *   `isFinalFailure`): intentos agotados, `UnrecoverableError`,
 *   `backoffStrategy` = -1, `maxStartedAttempts`, y los stalled por encima de
 *   `maxStalledCount` (BullMQ los marca como fallo diferido y el Worker que
 *   los recoge los falla con `UnrecoverableError`).
 * - Conciliación (`DeadLetterQueue.reconcile` / `QueueDeadLetterReconciler`):
 *   todo job que esté en `failed` de la cola original sin `dl-<id>`. Cubre
 *   caída del proceso entre `moveToFailed` y el alta en la DLQ, error al
 *   escribir en la DLQ (`'error'` aquí), un `failed` que no llegó a emitirse
 *   y Workers sin `DeadLetterProcessor`. `DeadLetterReconcileModule`
 *   (importado por el Worker) la planifica para cada subclase registrada.
 *
 * No redefinas `onFailed` (perdería `@OnWorkerEvent('failed')` y con él el
 * paso a la DLQ): el constructor lo rechaza. Para añadir lógica usa
 * `afterFailed`.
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
  /** Público para que la conciliación periódica comparta la misma instancia. */
  readonly deadLetter: DeadLetterQueue;

  constructor(dlq: DlqQueue | DeadLetterQueue) {
    super();
    if (this.onFailed !== DeadLetterProcessor.prototype.onFailed) {
      throw new Error(
        `${this.constructor.name} redefine onFailed y perdería el paso a la DLQ; usa afterFailed`,
      );
    }
    this.deadLetter =
      dlq instanceof DeadLetterQueue ? dlq : new DeadLetterQueue(dlq);
  }

  /** Reloj inyectable para pruebas. */
  protected now(): Date {
    return new Date();
  }

  /**
   * Hook tras procesar el evento `failed` (cualquier resultado salvo
   * `ignored`). Se ejecuta en el contexto del job.
   * Un error aquí se registra saneado y no cambia el resultado.
   */
  protected afterFailed(
    ...args: [outcome: FailedEventOutcome, job: Job, error: unknown]
  ): void | Promise<void> {
    void args; // Por defecto no hace nada.
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job | undefined,
    error: unknown,
  ): Promise<FailedEventOutcome> {
    if (!job) return 'ignored';
    // Fallo con reintento pendiente: no se registra nada (ya lo hizo `process`),
    // pero lo que registre `afterFailed` lleva el contexto del job.
    if (!isFinalFailure(job, error)) {
      await RequestContext.run(contextOfJob(job), () =>
        this.runAfterFailed('not-final', job, error),
      );
      return 'not-final';
    }

    return runInJobContext(
      job,
      async (_payload, context): Promise<FailedEventOutcome> => {
        const outcome = await this.toDeadLetter(job, error, context);
        await this.runAfterFailed(outcome, job, error);
        return outcome;
      },
      { logger: this.logger },
    );
  }

  private async toDeadLetter(
    job: Job,
    error: unknown,
    context: JobContext,
  ): Promise<FailedEventOutcome> {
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
  }

  private async runAfterFailed(
    outcome: FailedEventOutcome,
    job: Job,
    error: unknown,
  ): Promise<void> {
    try {
      await this.afterFailed(outcome, job, error);
    } catch (hookError) {
      this.logger.error({
        msg: 'Error en afterFailed',
        queue: job.queueName,
        jobId: job.id,
        ...sanitizeError(hookError),
      });
    }
  }
}
