import { Logger } from '@nestjs/common';
import { DeadLetterQueue } from './dead-letter';
import type {
  DlqQueue,
  FailedJobSource,
  ReconcileCursor,
  ReconcileOptions,
  ReconcileReport,
} from './dead-letter';
import { sanitizeError } from './sanitize';

/**
 * Puerto de conciliación de la DLQ (BE-01-FIX-03). Lo invocan el
 * barrido periódico (`DeadLetterReconcileModule`) o un operador. Ver
 * `DeadLetterQueue.reconcile`.
 */
export interface DeadLetterReconciler {
  reconcile(options?: ReconcileOptions): Promise<ReconcileReport>;
}

/** Guarda entre barridos el avance por los `failed` antiguos de una cola. */
export interface ReconcileCursorStore {
  load(queueName: string): Promise<ReconcileCursor>;
  save(queueName: string, cursor: ReconcileCursor): Promise<void>;
}

function sumReports(a: ReconcileReport, b: ReconcileReport): ReconcileReport {
  return {
    scanned: a.scanned + b.scanned,
    moved: a.moved + b.moved,
    duplicate: a.duplicate + b.duplicate,
    skipped: a.skipped + b.skipped,
    errors: a.errors + b.errors,
  };
}

/**
 * Concilia `failed` de una cola con su DLQ. Con `cursors`, cada barrido
 * examina los `maxJobs` más recientes y además un tramo de los antiguos
 * (`DeadLetterQueue.reconcileOlder`); sin él, solo los recientes. Después purga
 * las entradas vencidas (`DeadLetterQueue.purgeExpired`). Una sola
 * ejecución a la vez por instancia: las llamadas solapadas comparten el
 * barrido en curso. Registra un resumen (sin datos del job) y propaga los
 * errores de lectura de la cola tras registrarlos saneados.
 */
export class QueueDeadLetterReconciler implements DeadLetterReconciler {
  private readonly logger = new Logger(QueueDeadLetterReconciler.name);
  private readonly deadLetter: DeadLetterQueue;
  private running: Promise<ReconcileReport> | null = null;

  constructor(
    private readonly source: FailedJobSource,
    dlq: DlqQueue | DeadLetterQueue,
    private readonly cursors?: ReconcileCursorStore,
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

  private async sweep(options: ReconcileOptions): Promise<ReconcileReport> {
    const recent = await this.deadLetter.reconcile(this.source, options);
    if (!this.cursors) return recent;
    const from = await this.cursors.load(this.source.name);
    const older = await this.deadLetter.reconcileOlder(
      this.source,
      from,
      options,
    );
    // Después del tramo: si falla a medias, el siguiente barrido lo repite.
    if (older.cursor !== from) {
      await this.cursors.save(this.source.name, older.cursor);
    }
    return sumReports(recent, older.report);
  }

  private async run(options: ReconcileOptions): Promise<ReconcileReport> {
    const fields = {
      queue: this.source.name,
      deadLetterQueue: this.deadLetter.name,
    };
    try {
      const report = await this.sweep(options);
      const purged = await this.deadLetter.purgeExpired();
      if (purged > 0) {
        this.logger.log({
          msg: 'Entradas vencidas quitadas de la DLQ',
          ...fields,
          purged,
        });
      }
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
