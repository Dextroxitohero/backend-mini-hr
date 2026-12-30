import { redisOptionsFromUrl } from '@app/queue';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import type { DependencyProbe } from './dependency-probe';

/** Subconjunto de ioredis que usa la sonda (inyectable en pruebas). */
export interface RedisPingClient {
  /** `end`: conexión cerrada y sin reintentos pendientes. */
  readonly status: string;
  connect(): Promise<void>;
  ping(): Promise<string>;
  disconnect(): void;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type RedisClientFactory = (options: RedisOptions) => RedisPingClient;

const defaultFactory: RedisClientFactory = (options) => new Redis(options);

/**
 * Sonda de Redis: conexión efímera por comprobación, `PING` y cierre. Sin
 * reintentos ni cola offline, para que una caída se vea como fallo inmediato
 * y no como espera. No reutiliza conexiones: cada `/ready` refleja el estado
 * actual (sin caché que oculte caídas).
 */
export class RedisPingProbe implements DependencyProbe {
  private readonly options: RedisOptions;

  constructor(
    redisUrl: string,
    private readonly createClient: RedisClientFactory = defaultFactory,
  ) {
    this.options = {
      ...redisOptionsFromUrl(redisUrl),
      lazyConnect: true,
      enableOfflineQueue: false,
      enableReadyCheck: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      reconnectOnError: () => false,
    };
  }

  async check(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new Error('aborted');
    const client = this.createClient(this.options);
    // Los errores se reflejan en la promesa; no se registran (pueden traer
    // host o mensajes del servidor) ni quedan como evento sin manejar.
    client.on('error', () => undefined);
    const onAbort = (): void => client.disconnect();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      await client.connect();
      const reply = await client.ping();
      if (reply !== 'PONG') throw new Error('unexpected reply');
    } finally {
      signal.removeEventListener('abort', onAbort);
      // Con el socket ya cerrado, `disconnect()` de ioredis programa un timer de
      // 2 s que nadie cancela (espera un `close` que ya ocurrió).
      if (client.status !== 'end') client.disconnect();
    }
  }
}
