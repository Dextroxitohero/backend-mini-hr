import { setTimeout as sleep } from 'node:timers/promises';
import type { Job } from 'bullmq';
import { withoutEmailSecrets } from '@app/notifications';

/** Esperas entre los intentos de borrado. */
export const REMOVE_RETRY_DELAYS_MS: readonly number[] = [250, 1_000];

/**
 * Borra los secretos del job guardado en Redis. Devuelve `false` si no tenía.
 * Rechaza con el último error si fallan todos los intentos.
 */
export async function removeSecrets(
  job: Job,
  retryDelaysMs: readonly number[] = REMOVE_RETRY_DELAYS_MS,
): Promise<boolean> {
  // Una sola vez: `updateData` cambia `job.data` aunque Redis falle.
  const data = withoutEmailSecrets(job.data);
  if (data === job.data) return false;
  for (const delay of retryDelaysMs) {
    try {
      await job.updateData(data);
      return true;
    } catch {
      await sleep(delay);
    }
  }
  await job.updateData(data);
  return true;
}
