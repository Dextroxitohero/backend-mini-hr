import { integer, workerConfigSchema } from '@app/config';
import type { ConfigOf } from '@app/config';

/**
 * 8 s: por debajo de los 10 s que Docker espera tras `SIGTERM` antes de
 * `SIGKILL`, para que el aviso llegue a registrarse. Si la plataforma concede
 * más tiempo, se puede subir hasta quedar por debajo de él.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 8_000;

/**
 * Configuración del proceso Worker: el esquema común más lo que solo usa su
 * arranque.
 */
export const workerProcessConfigSchema = {
  ...workerConfigSchema,
  WORKER_SHUTDOWN_TIMEOUT_MS: integer({
    min: 1_000,
    max: 300_000,
    default: DEFAULT_SHUTDOWN_TIMEOUT_MS,
    description:
      'Tiempo máximo (ms) de cierre del Worker tras la señal de apagado; al vencer se registra un aviso y el proceso termina.',
  }),
} as const;

export type WorkerProcessConfig = ConfigOf<typeof workerProcessConfigSchema>;
