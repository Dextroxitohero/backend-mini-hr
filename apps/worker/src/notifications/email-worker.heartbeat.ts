import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type {
  BeforeApplicationShutdown,
  OnApplicationBootstrap,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { formatInstant } from '@app/common';
import { EMAIL_QUEUE, EMAIL_WORKER_HEARTBEAT } from '@app/notifications';
import { sanitizeError } from '@app/queue';
import { EmailProcessor } from './email.processor';

/** Cada cuánto se renueva la señal. */
export const HEARTBEAT_INTERVAL_MS = 30_000;
/** Lo que dura: tolera dos renovaciones perdidas. */
export const HEARTBEAT_TTL_MS = 90_000;

/**
 * Señal de vida del Worker de correo (BE-07-002-FIX, riesgo 1). Un Worker caído
 * no puede avisar de que lo está, así que avisa la ausencia de la clave: la
 * consulta el monitor (`libs/notifications/README.md`). Es común a todas las
 * réplicas; al cerrar no se borra, porque puede quedar otra en marcha.
 */
@Injectable()
export class EmailWorkerHeartbeat
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(EmailWorkerHeartbeat.name);
  private timer: NodeJS.Timeout | undefined;
  private beating = false;

  constructor(
    @InjectQueue(EMAIL_QUEUE) private readonly queue: Queue,
    private readonly processor: EmailProcessor,
  ) {}

  /** No espera a Redis, para no retrasar el arranque. */
  onApplicationBootstrap(): void {
    void this.beat();
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_INTERVAL_MS);
    this.timer.unref();
  }

  beforeApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Nunca rechaza. Con Redis caído no se acumulan escrituras. */
  async beat(): Promise<void> {
    if (this.beating) return;
    this.beating = true;
    try {
      // El proceso puede seguir vivo sin consumir la cola.
      const { worker } = this.processor;
      if (!worker.isRunning() || worker.isPaused()) return;
      const client = await this.queue.getBackend().client;
      await client.set(
        this.queue.toKey(EMAIL_WORKER_HEARTBEAT),
        formatInstant(new Date()),
        { PX: HEARTBEAT_TTL_MS },
      );
    } catch (error) {
      this.logger.error({
        msg: 'No se pudo renovar la señal de vida del Worker de correo',
        queue: EMAIL_QUEUE,
        ...sanitizeError(error),
      });
    } finally {
      this.beating = false;
    }
  }
}
