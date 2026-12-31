import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { DynamicModule, Logger, Module } from '@nestjs/common';
import type { DefaultJobOptions, Queue } from 'bullmq';
import {
  deadLetterQueueName,
  assertQueueName,
  DEFAULT_JOB_OPTIONS,
} from './job-policy';
import { redisOptionsFromUrl } from './redis-options';
import { sanitizeError } from './sanitize';

export interface QueueModuleOptions {
  /** `REDIS_URL` validada por `@app/config`. */
  readonly redisUrl: string;
  /** Prefijo de claves en Redis. Default: `mini-hr`. */
  readonly prefix?: string;
}

/** Cola con política propia: lo que no indique `jobOptions` usa la general. */
export interface QueueRegistration {
  readonly name: string;
  readonly jobOptions?: DefaultJobOptions;
}

const logger = new Logger('QueueModule');

/** Sin listener `error`, BullMQ escribe los errores de Redis en `console`. */
function logQueueErrors(...queues: Queue[]): true {
  for (const queue of queues) {
    queue.on('error', (error) =>
      logger.error({
        msg: 'Error de Redis en una cola',
        queue: queue.name,
        ...sanitizeError(error),
      }),
    );
  }
  return true;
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

  static registerQueue(
    ...registrations: (string | QueueRegistration)[]
  ): DynamicModule {
    const queues = registrations.flatMap((registration) => {
      const { name, jobOptions } =
        typeof registration === 'string'
          ? { name: registration, jobOptions: undefined }
          : registration;
      return [
        {
          name: assertQueueName(name),
          // `@nestjs/bullmq` sustituye las opciones de `forRoot`, no las combina.
          ...(jobOptions
            ? { defaultJobOptions: { ...DEFAULT_JOB_OPTIONS, ...jobOptions } }
            : {}),
        },
        { name: deadLetterQueueName(name) },
      ];
    });
    const bull = BullModule.registerQueue(...queues);
    return {
      module: QueueModule,
      imports: [bull],
      providers: [
        {
          provide: Symbol('QUEUE_ERROR_LISTENERS'),
          useFactory: logQueueErrors,
          inject: queues.map(({ name }) => getQueueToken(name)),
        },
      ],
      exports: [bull],
    };
  }
}
