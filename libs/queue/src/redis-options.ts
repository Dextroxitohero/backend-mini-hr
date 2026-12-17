import type { RedisOptions } from 'bullmq';

/**
 * Convierte `REDIS_URL` (`redis://[user]:[password]@host:port/db` o `rediss://`)
 * en opciones de conexión para BullMQ/ioredis.
 *
 * `maxRetriesPerRequest: null` es obligatorio para los Workers de BullMQ: los
 * comandos bloqueantes no deben fallar por reintentos de ioredis.
 * La URL ya fue validada como secreto por `@app/config`; aquí no se registra.
 */
export function redisOptionsFromUrl(url: string): RedisOptions {
  const parsed = new URL(url);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL debe usar protocolo redis o rediss');
  }

  const dbPath = parsed.pathname.replace(/^\//, '');
  if (dbPath !== '' && !/^\d+$/.test(dbPath)) {
    throw new Error(
      'REDIS_URL: la base de datos debe ser un entero (/0, /1...)',
    );
  }

  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 6379,
    ...(parsed.username
      ? { username: decodeURIComponent(parsed.username) }
      : {}),
    ...(parsed.password
      ? { password: decodeURIComponent(parsed.password) }
      : {}),
    db: dbPath === '' ? 0 : Number(dbPath),
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  };
}
