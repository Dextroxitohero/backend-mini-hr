import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/**
 * Carga un archivo `.env` local si existe (desarrollo). Las variables ya
 * definidas en el entorno tienen prioridad y nunca se sobrescriben.
 * Devuelve solo los nombres cargados, nunca los valores.
 *
 * En staging/producción no debe existir `.env`: las variables llegan del
 * entorno de ejecución (gestor de secretos, X-P0-05).
 */
export function loadEnvFile(
  path = resolve(process.cwd(), '.env'),
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (!existsSync(path)) return [];
  const parsed = parseEnv(readFileSync(path, 'utf8'));
  const loaded: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined && value !== undefined) {
      env[key] = value;
      loaded.push(key);
    }
  }
  return loaded;
}
