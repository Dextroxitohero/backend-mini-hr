import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';

/**
 * Mantiene vivo el proceso del Worker hasta recibir una señal de apagado.
 *
 * Placeholder: BE-01-010 dejó la conexión BullMQ lista, pero aún no hay
 * processors de dominio. Cuando exista el primero, él mantendrá vivo el
 * event loop y este servicio podrá eliminarse.
 */
@Injectable()
export class WorkerLifecycleService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(WorkerLifecycleService.name);
  private keepAlive: NodeJS.Timeout | undefined;

  onApplicationBootstrap(): void {
    this.keepAlive = setInterval(() => undefined, 60_000);
    this.logger.log('Worker iniciado');
  }

  onApplicationShutdown(signal?: string): void {
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = undefined;
    }
    this.logger.log(`Worker detenido${signal ? ` (${signal})` : ''}`);
  }

  isRunning(): boolean {
    return this.keepAlive !== undefined;
  }
}
