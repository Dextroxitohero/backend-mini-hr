import { setTimeout as sleep } from 'node:timers/promises';

/** Esperas entre los intentos de una escritura posterior al envío. */
export const WRITE_RETRY_DELAYS_MS: readonly number[] = [250, 1_000];

/** Un intento más que esperas. Rechaza con el error del último. */
export async function withRetries<T>(
  write: () => Promise<T>,
  delaysMs: readonly number[] = WRITE_RETRY_DELAYS_MS,
): Promise<T> {
  for (const delay of delaysMs) {
    try {
      return await write();
    } catch {
      await sleep(delay);
    }
  }
  return write();
}
