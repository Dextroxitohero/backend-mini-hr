import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { DeadLetterQueue } from './dead-letter';
import type {
  FailedJobSource,
  ReconcileOptions,
  ReconcileReport,
} from './dead-letter';
import { sanitizeError } from './sanitize';

type DlqQueue = Pick<Queue, 'add' | 'getJob' | 'getWaiting' | 'name'>;

/**
 * Puerto de conciliación de la DLQ (BE-01-FIX-03). Lo invoca quien planifique
 * el barrido (cron, `upsertJobScheduler`, endpoint operativo...): esta
 * librería no trae scheduler propio. Ver `DeadLetterQueue.reconcile`.
 */
export interface DeadLetterReconciler {
  reconcile(options?: ReconcileOptions): Promise<ReconcileReport>;
}

/**
 * Concilia `failed` de una cola con su DLQ. Una sola ejecución a la vez por
 * instancia: las llamadas solapadas comparten el barrido en curso. Registra
 * un resumen (sin datos del job) y propaga los errores de lectura de la cola
 * tras registrarlos saneados.
 */
export class QueueDeadLetterReconciler implements DeadLetterReconciler {
  private readonly logger = new Logger(QueueDeadLetterReconciler.name);
  private readonly deadLetter: DeadLetterQueue;
  private running: Promise<ReconcileReport> | null = null;

  constructor(
    private readonly source: FailedJobSource,
    dlq: DlqQueue | DeadLetterQueue,
  ) {
    this.deadLetter =
      dlq instanceof DeadLetterQueue ? dlq : new DeadLetterQueue(dlq);
  }

  reconcile(options: ReconcileOptions = {}): Promise<ReconcileReport> {
    if (this.running) return this.running;
    const run = this.run(options);
    this.running = run;
    const clear = () => {
      this.running = null;
    };
    run.then(clear, clear);
    return run;
  }

  private async run(options: ReconcileOptions): Promise<ReconcileReport> {
    const fields = {
      queue: this.source.name,
      deadLetterQueue: this.deadLetter.name,
    };
    try {
      const report = await this.deadLetter.reconcile(this.source, options);
      if (report.moved > 0 || report.errors > 0) {
        this.logger.warn({
          msg: 'Conciliación de la DLQ',
          ...fields,
          ...report,
        });
      } else {
        this.logger.log({
          msg: 'Conciliación de la DLQ',
          ...fields,
          ...report,
        });
      }
      return report;
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo conciliar la DLQ',
        ...fields,
        ...sanitizeError(error),
      });
      throw error;
    }
  }
}
