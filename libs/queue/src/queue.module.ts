import { BullModule } from '@nestjs/bullmq';
import { DynamicModule, Module } from '@nestjs/common';
import {
  deadLetterQueueName,
  assertQueueName,
  DEFAULT_JOB_OPTIONS,
} from './job-policy';
import { redisOptionsFromUrl } from './redis-options';

export interface QueueModuleOptions {
  /** `REDIS_URL` validada por `@app/config`. */
  readonly redisUrl: string;
  /** Prefijo de claves en Redis. Default: `mini-hr`. */
  readonly prefix?: string;
}

/**
 * Integración BullMQ del backend. `forRoot` una vez por app (conexión y
 * política por defecto); `registerQueue` por cada cola, que registra también
 * su DLQ (`<cola>.dlq`).
 */
@Module({})
export class QueueModule {
  static forRoot(options: QueueModuleOptions): DynamicModule {
    return {
      module: QueueModule,
      global: true,
      imports: [
        BullModule.forRoot({
          connection: redisOptionsFromUrl(options.redisUrl),
          prefix: options.prefix ?? 'mini-hr',
          defaultJobOptions: DEFAULT_JOB_OPTIONS,
        }),
      ],
      exports: [BullModule],
    };
  }

  static registerQueue(...names: string[]): DynamicModule {
    const queues = names.flatMap((name) => [
      { name: assertQueueName(name) },
      { name: deadLetterQueueName(name) },
    ]);
    const bull = BullModule.registerQueue(...queues);
    return {
      module: QueueModule,
      imports: [bull],
      exports: [bull],
    };
  }
}
