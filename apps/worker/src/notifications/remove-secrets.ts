import type { Job } from 'bullmq';
import { withoutDeliveredEmail, withoutEmailSecrets } from '@app/notifications';
import { withRetries } from './with-retries';

/**
 * Borra los secretos del job guardado en Redis. Devuelve `false` si no tenía.
 * Rechaza con el último error si fallan todos los intentos.
 */
export function removeSecrets(
  job: Job,
  retryDelaysMs?: readonly number[],
): Promise<boolean> {
  return replaceData(job, withoutEmailSecrets, retryDelaysMs);
}

/**
 * Borra de un job enviado la dirección, las variables y los secretos. Devuelve y
 * rechaza igual que `removeSecrets`.
 */
export function removeDeliveredEmail(
  job: Job,
  retryDelaysMs?: readonly number[],
): Promise<boolean> {
  return replaceData(job, withoutDeliveredEmail, retryDelaysMs);
}

async function replaceData(
  job: Job,
  clean: (data: unknown) => unknown,
  retryDelaysMs: readonly number[] | undefined,
): Promise<boolean> {
  // Una sola vez: `updateData` cambia `job.data` aunque Redis falle.
  const data = clean(job.data);
  if (data === job.data) return false;
  await withRetries(() => job.updateData(data), retryDelaysMs);
  return true;
}
