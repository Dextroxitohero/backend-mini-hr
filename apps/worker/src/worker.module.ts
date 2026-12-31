import { DynamicModule, Module } from '@nestjs/common';
import type { EmailConfig, EmailQueueConfig, WorkerConfig } from '@app/config';
import { DeadLetterReconcileModule, QueueModule } from '@app/queue';
import { NotificationsModule } from './notifications/notifications.module';
import { WorkerLifecycleService } from './worker-lifecycle.service';

/**
 * Módulo raíz del Worker (sin HTTP público). Conecta BullMQ a Redis con la
 * política de reintentos/DLQ de `@app/queue`. Los processors de cada dominio
 * (p. ej. correo, 07-notifications) extienden `DeadLetterProcessor` de
 * `@app/queue` (contexto + paso automático a `<cola>.dlq`) y se registran aquí con
 * `QueueModule.registerQueue(...)`. `DeadLetterReconcileModule` los descubre y
 * concilia periódicamente cada cola con su DLQ; no hay que registrar nada más.
 */
@Module({})
export class WorkerModule {
  static register(
    config: Pick<WorkerConfig, 'REDIS_URL'> & EmailConfig & EmailQueueConfig,
  ): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        QueueModule.forRoot({ redisUrl: config.REDIS_URL }),
        DeadLetterReconcileModule.register(),
        NotificationsModule.register(config),
      ],
      providers: [WorkerLifecycleService],
    };
  }
}
