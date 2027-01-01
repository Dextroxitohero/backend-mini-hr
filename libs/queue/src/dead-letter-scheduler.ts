import { getQueueToken } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Module } from '@nestjs/common';
import type {
  BeforeApplicationShutdown,
  DynamicModule,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { DiscoveryModule, DiscoveryService, ModuleRef } from '@nestjs/core';
import { RequestContext } from '@app/common';
import { Queue, Worker } from 'bullmq';
import type { Job, QueueOptions } from 'bullmq';
import {
  DEFAULT_RECONCILE_MAX_JOBS,
  DEFAULT_RECONCILE_PAGE_SIZE,
} from './dead-letter';
import type { ReconcileCursor } from './dead-letter';
import { DeadLetterProcessor } from './dead-letter-processor';
import { QueueDeadLetterReconciler } from './dead-letter-reconciler';
import type { ReconcileCursorStore } from './dead-letter-reconciler';
import { generatedRequestId } from './job-context';
import { deadLetterQueueName } from './job-policy';
import { sanitizeError } from './sanitize';

/** Cola técnica de los barridos (sin DLQ propia: el siguiente barrido repite). */
export const DEAD_LETTER_RECONCILE_QUEUE = 'dead-letter-reconcile';

/** Cada cuánto se concilia cada cola: 5 min. */
export const DEFAULT_RECONCILE_INTERVAL_MS = 5 * 60_000;

/** Espera antes de reintentar una planificación que falló. */
const SETUP_RETRY_MS = 30_000;

/** Límites admitidos; fuera de ellos el Worker no arranca. */
const LIMITS = {
  intervalMs: { min: 10_000, max: 86_400_000 },
  pageSize: { min: 1, max: 1_000 },
  maxJobs: { min: 1, max: 10_000 },
} as const;

export interface ReconcileScheduleOptions {
  /** Intervalo entre barridos de una cola (10 s..24 h; por defecto 5 min). */
  readonly intervalMs?: number;
  /** Jobs por página (1..1000; por defecto 100). */
  readonly pageSize?: number;
  /**
   * Cupo de jobs `failed` por barrido (1..10000; por defecto 1000). Cada
   * barrido examina los `maxJobs` más recientes y, si hay más, otros `maxJobs`
   * de los antiguos, siguiendo donde acabó el anterior (hasta 2 x `maxJobs`).
   * Con F jobs en `failed`, todos quedan examinados en 2 x ceil(F / maxJobs)
   * barridos como mucho: con los valores por defecto y F = 50 000, unas 8 h,
   * frente a los 14 días que los conserva `removeOnFail`.
   */
  readonly maxJobs?: number;
}

/** Aplica los valores por defecto y rechaza los que están fuera de rango. */
export function resolveReconcileSchedule(
  options: ReconcileScheduleOptions = {},
): Required<ReconcileScheduleOptions> {
  const resolved = {
    intervalMs: options.intervalMs ?? DEFAULT_RECONCILE_INTERVAL_MS,
    pageSize: options.pageSize ?? DEFAULT_RECONCILE_PAGE_SIZE,
    maxJobs: options.maxJobs ?? DEFAULT_RECONCILE_MAX_JOBS,
  };
  for (const key of ['intervalMs', 'pageSize', 'maxJobs'] as const) {
    const { min, max } = LIMITS[key];
    const value = resolved[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(
        `Conciliación de la DLQ: ${key} debe ser un entero entre ${min} y ${max}`,
      );
    }
  }
  return resolved;
}

/**
 * Cursores en Redis: hash `<prefix>:dead-letter-reconcile:cursors`, un campo
 * por cola. Los comparten todas las réplicas y sobreviven a los reinicios. Un
 * valor ilegible equivale a empezar otra vuelta.
 */
class RedisReconcileCursors implements ReconcileCursorStore {
  /** La cola técnica se crea al arrancar, después de descubrir las colas. */
  constructor(private readonly technicalQueue: () => Queue) {}

  async load(queueName: string): Promise<ReconcileCursor> {
    const queue = this.technicalQueue();
    const client = await queue.getBackend().client;
    const stored = await client.hget(queue.toKey('cursors'), queueName);
    return stored !== null && /^\d{1,15}$/.test(stored) ? Number(stored) : null;
  }

  async save(queueName: string, cursor: ReconcileCursor): Promise<void> {
    const queue = this.technicalQueue();
    const client = await queue.getBackend().client;
    const key = queue.toKey('cursors');
    if (cursor === null) await client.hdel(key, queueName);
    else await client.hset(key, { [queueName]: cursor });
  }
}

const SCHEDULE_OPTIONS = Symbol('DEAD_LETTER_RECONCILE_OPTIONS');

/**
 * Conciliación periódica de la DLQ (BE-01-FIX-04).
 *
 * Al arrancar descubre los `DeadLetterProcessor` del proceso y crea o
 * actualiza un job scheduler de BullMQ por cola (id = nombre de la cola) en
 * `dead-letter-reconcile`. El primer barrido sale al crear el scheduler y
 * después uno por intervalo. Sin ningún `DeadLetterProcessor` no abre
 * conexiones a Redis.
 *
 * Sin solapes:
 * - En un proceso: Worker técnico con concurrencia 1 y un único
 *   `QueueDeadLetterReconciler` (single-flight) por cola.
 * - Entre procesos: un scheduler por cola (todas las réplicas hacen upsert del
 *   mismo id) y concurrencia global 1 en la cola técnica, fijada antes de
 *   crear Worker y schedulers: BullMQ activa un solo barrido a la vez.
 * - Límite: si un proceso pierde el lock del job (event loop bloqueado o Redis
 *   inaccesible más de `lockDuration`, 30 s), BullMQ puede dárselo a otro
 *   mientras el primero sigue. También puede coincidir un `reconcile` lanzado
 *   a mano desde otro proceso. Es inocuo: el alta usa `dl-<id>`, que BullMQ
 *   deduplica, y un cursor pisado solo retrasa jobs a la vuelta siguiente.
 *
 * Los `failed` antiguos se recorren por tramos con un cursor por cola guardado
 * en Redis (ver `DeadLetterQueue.reconcileOlder`).
 *
 * Al retirar una cola del código su scheduler sigue en Redis (borrarlo aquí
 * rompería despliegues graduales): hay que quitarlo con
 * `queue.removeJobScheduler('<cola>')`. Mientras, sus jobs solo dejan un warn.
 */
@Injectable()
export class DeadLetterReconcileScheduler
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly logger = new Logger(DeadLetterReconcileScheduler.name);
  private readonly reconcilers = new Map<string, QueueDeadLetterReconciler>();
  /** Colas cuyo scheduler aún no se ha guardado en Redis. */
  private readonly pending = new Set<string>();
  private readonly cursors = new RedisReconcileCursors(
    () => this.queue as Queue,
  );
  private queue: Queue | undefined;
  private worker: Worker | undefined;
  private retryTimer: NodeJS.Timeout | undefined;
  private closing = false;

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly moduleRef: ModuleRef,
    @Inject(SCHEDULE_OPTIONS)
    private readonly options: Required<ReconcileScheduleOptions>,
  ) {}

  /**
   * No espera a Redis (si está caído, ioredis encola los comandos y bloquearía
   * el arranque). Sí falla si un processor no tiene su cola registrada.
   */
  onApplicationBootstrap(): void {
    const connection = this.discover();
    if (!connection) return;
    const { connection: redis, prefix } = connection;
    this.queue = new Queue(DEAD_LETTER_RECONCILE_QUEUE, {
      connection: redis,
      prefix,
    });
    this.queue.on('error', (error) => this.logRedisError(error));
    void this.setup(this.queue, { connection: redis, prefix });
  }

  /** Antes de que `@nestjs/bullmq` cierre las colas que usa el barrido. */
  async beforeApplicationShutdown(): Promise<void> {
    this.closing = true;
    clearTimeout(this.retryTimer);
    // Espera al barrido en curso.
    await this.worker?.close();
    await this.queue?.close();
  }

  /** Colas con conciliación planificada en este proceso. */
  get queueNames(): string[] {
    return [...this.reconcilers.keys()];
  }

  /** Registra un conciliador por cola; devuelve las opciones de conexión. */
  private discover(): QueueOptions | undefined {
    let options: QueueOptions | undefined;
    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as unknown;
      if (!(instance instanceof DeadLetterProcessor)) continue;
      if (!wrapper.isDependencyTreeStatic()) {
        // Tampoco recibe el evento `failed` (@nestjs/bullmq lo ignora).
        this.logger.warn({
          msg: 'DeadLetterProcessor con scope de request: sin conciliación',
          processor: String(wrapper.name),
        });
        continue;
      }
      const deadLetter = instance.deadLetter;
      const name = deadLetter.name.replace(/\.dlq$/, '');
      if (deadLetter.name !== deadLetterQueueName(name)) {
        throw new Error(`${wrapper.name}: la DLQ inyectada no es <cola>.dlq`);
      }
      if (this.reconcilers.has(name)) continue;
      const source = this.sourceQueue(name);
      options ??= source.opts;
      this.reconcilers.set(
        name,
        new QueueDeadLetterReconciler(source, deadLetter, this.cursors),
      );
      this.pending.add(name);
    }
    return options;
  }

  private sourceQueue(name: string): Queue {
    try {
      return this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
    } catch {
      throw new Error(
        `La cola "${name}" no está registrada; usa QueueModule.registerQueue('${name}')`,
      );
    }
  }

  /** Planifica las colas pendientes; lo que falle se reintenta más tarde. */
  private async setup(queue: Queue, options: QueueOptions): Promise<void> {
    try {
      // Primero el límite global: sin él no se garantiza la ausencia de solapes.
      await queue.setGlobalConcurrency(1);
      for (const name of [...this.pending]) {
        if (this.closing) return;
        await queue.upsertJobScheduler(
          name,
          { every: this.options.intervalMs },
          {
            name: 'reconcile',
            data: { queue: name },
            opts: {
              // Sin reintentos: el siguiente intervalo repite el barrido.
              attempts: 1,
              removeOnComplete: { count: 100 },
              removeOnFail: { count: 100 },
            },
          },
        );
        this.pending.delete(name);
      }
      if (this.closing || this.worker) return;
      this.worker = new Worker(
        DEAD_LETTER_RECONCILE_QUEUE,
        (job: Job) => this.sweep(job),
        { ...options, concurrency: 1 },
      );
      this.worker.on('error', (error) => this.logRedisError(error));
      this.logger.log({
        msg: 'Conciliación periódica de la DLQ planificada',
        queues: this.queueNames,
        ...this.options,
      });
    } catch (error) {
      if (this.closing) return;
      this.logger.error({
        msg: 'No se pudo planificar la conciliación de la DLQ; se reintentará',
        queues: [...this.pending],
        ...sanitizeError(error),
      });
      this.retryTimer = setTimeout(
        () => void this.setup(queue, options),
        SETUP_RETRY_MS,
      );
      this.retryTimer.unref();
    }
  }

  /**
   * Un barrido. Cada uno es un job distinto y lleva su propio `requestId` en los
   * logs (§4); si BullMQ repite el mismo job, lo conserva.
   */
  private sweep(job: Job): Promise<void> {
    return RequestContext.run(
      { requestId: generatedRequestId(job), tenantId: null },
      async () => {
        const name = (job.data as { queue?: unknown } | undefined)?.queue;
        const reconciler =
          typeof name === 'string' ? this.reconcilers.get(name) : undefined;
        if (!reconciler) {
          // Cola retirada, o de otra versión durante un despliegue gradual.
          this.logger.warn({
            msg: 'Conciliación de una cola no registrada en este Worker; se omite',
            jobId: job.id,
          });
          return;
        }
        try {
          await reconciler.reconcile({
            pageSize: this.options.pageSize,
            maxJobs: this.options.maxJobs,
          });
        } catch (error) {
          // Ya registrado por el conciliador. BullMQ guarda mensaje y stack en
          // Redis: se relanza sin credenciales.
          throw new Error(sanitizeError(error).failedReason);
        }
      },
    );
  }

  private logRedisError(error: unknown): void {
    this.logger.error({
      msg: 'Error de Redis en la conciliación de la DLQ',
      ...sanitizeError(error),
    });
  }
}

/**
 * Importar una vez, solo en el Worker, junto a `QueueModule.forRoot`. Los
 * límites son opciones del módulo; no hay variables de entorno.
 */
@Module({})
export class DeadLetterReconcileModule {
  static register(options: ReconcileScheduleOptions = {}): DynamicModule {
    return {
      module: DeadLetterReconcileModule,
      imports: [DiscoveryModule],
      providers: [
        {
          provide: SCHEDULE_OPTIONS,
          useValue: resolveReconcileSchedule(options),
        },
        DeadLetterReconcileScheduler,
      ],
      exports: [DeadLetterReconcileScheduler],
    };
  }
}
