import type { Job } from 'bullmq';
import { withoutEmailSecrets } from '@app/notifications';
import { withRetries } from './with-retries';

/**
 * Borra los secretos del job guardado en Redis. Devuelve `false` si no tenía.
 * Rechaza con el último error si fallan todos los intentos.
 */
export async function removeSecrets(
  job: Job,
  retryDelaysMs?: readonly number[],
): Promise<boolean> {
  // Una sola vez: `updateData` cambia `job.data` aunque Redis falle.
  const data = withoutEmailSecrets(job.data);
  if (data === job.data) return false;
  await withRetries(() => job.updateData(data), retryDelaysMs);
  return true;
}
