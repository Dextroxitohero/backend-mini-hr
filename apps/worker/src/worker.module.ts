import { Module } from '@nestjs/common';
import { WorkerLifecycleService } from './worker-lifecycle.service';

/**
 * Módulo raíz del Worker (sin HTTP público). Colas BullMQ: BE-01-010.
 */
@Module({
  providers: [WorkerLifecycleService],
})
export class WorkerModule {}
