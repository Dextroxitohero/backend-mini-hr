import { randomUUID } from 'node:crypto';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type {
  BeforeApplicationShutdown,
  OnApplicationBootstrap,
} from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { RequestContext } from '@app/common';
import { EMAIL_QUEUE, isEmailJobExpired } from '@app/notifications';
import { sanitizeError } from '@app/queue';
import { removeDeliveredEmail, removeSecrets } from './remove-secrets';

/** Cada cuánto se repasa la cola. */
export const SECRETS_SWEEP_INTERVAL_MS = 60_000;
/** Margen por diferencias de reloj entre Workers. */
const OVERLAP_MS = 5 * 60_000;
const PAGE_SIZE = 100;

const FINISHED = ['completed', 'failed'] as const;
/** Sin `active`: si su Worker cayó, BullMQ lo devuelve a `waiting`. */
const PENDING = ['waiting', 'prioritized', 'delayed'] as const;

/**
 * Borra de la cola `email` los secretos que ya no hacen falta y siguen ahí: los
 * de jobs terminados cuyo borrado no llegó a hacerse (caída del Worker o fallo
 * de Redis) y los de jobs pendientes ya caducados. De los enviados borra también
 * la dirección y las variables. Se ejecuta al arrancar y cada minuto. Varias réplicas pueden coincidir: el borrado es idempotente.
 *
 * El primer repaso recorre todos los jobs terminados; los siguientes, solo los
 * que terminaron desde el último repaso sin errores.
 */
@Injectable()
export class EmailSecretsSweeper
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(EmailSecretsSweeper.name);
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private closing = false;
  /** Los jobs que terminaron antes ya están repasados. */
  private sweptUntil = 0;

  constructor(@InjectQueue(EMAIL_QUEUE) private readonly queue: Queue) {}

  /** No espera a Redis: si está caído, el repaso se hace al reconectar. */
  onApplicationBootstrap(): void {
    void this.sweep();
    this.timer = setInterval(
      () => void this.sweep(),
      SECRETS_SWEEP_INTERVAL_MS,
    );
    this.timer.unref();
  }

  /** Antes de que `@nestjs/bullmq` cierre la cola. */
  async beforeApplicationShutdown(): Promise<void> {
    this.closing = true;
    clearInterval(this.timer);
    await this.running;
  }

  /** Un repaso. Nunca rechaza; las llamadas solapadas comparten el actual. */
  sweep(): Promise<void> {
    this.running ??= RequestContext.run(
      { requestId: randomUUID(), tenantId: null },
      () => this.run(),
    ).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    const startedAt = Date.now();
    const report = { cleaned: 0, errors: 0 };
    try {
      for (const state of PENDING) {
        for await (const job of this.jobs(state)) {
          if (isEmailJobExpired(job.data)) {
            await this.clean(job, removeSecrets, report);
          }
        }
      }
      for (const state of FINISHED) {
        const remove =
          state === 'completed' ? removeDeliveredEmail : removeSecrets;
        // De más a menos reciente.
        for await (const job of this.jobs(state)) {
          if (job.finishedOn && job.finishedOn < this.sweptUntil) break;
          await this.clean(job, remove, report);
        }
      }
      if (report.errors === 0 && !this.closing) {
        this.sweptUntil = startedAt - OVERLAP_MS;
      }
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo completar el repaso de secretos; se reintentará',
        queue: EMAIL_QUEUE,
        ...sanitizeError(error),
      });
    }
    if (report.cleaned > 0 || report.errors > 0) {
      this.logger.warn({
        msg: 'Repaso de secretos de la cola de correo',
        queue: EMAIL_QUEUE,
        ...report,
      });
    }
  }

  private async *jobs(
    state: (typeof PENDING | typeof FINISHED)[number],
  ): AsyncGenerator<Job> {
    // El final lo marca el total: `getJobs` omite los ids sin job. Se lee en
    // cada página porque los jobs que terminan entretanto se ponen al principio
    // y desplazan a los antiguos; repetir alguno no importa.
    for (
      let start = 0;
      start < (await this.queue.getJobCountByTypes(state));
      start += PAGE_SIZE
    ) {
      if (this.closing) return;
      yield* (await this.queue.getJobs(
        [state],
        start,
        start + PAGE_SIZE - 1,
      )) as Job[];
    }
  }

  private async clean(
    job: Job,
    remove: typeof removeSecrets,
    report: { cleaned: number; errors: number },
  ): Promise<void> {
    try {
      // Sin esperas: lo que falle se repite en el siguiente repaso.
      if (await remove(job, [])) report.cleaned += 1;
    } catch {
      report.errors += 1;
    }
  }
}
