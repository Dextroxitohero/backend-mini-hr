/**
 * Resuelve un puerto TCP a partir de una variable de entorno.
 *
 * Regla: si la variable no está definida (o está vacía) se usa el puerto de
 * desarrollo indicado; si está definida pero no es un entero en 1..65535 se
 * lanza un error para no arrancar escuchando en un puerto inesperado.
 *
 * Los puertos no son secretos. La configuración tipada completa y la
 * validación de secretos al arranque pertenecen a BE-01-002.
 */
export function resolvePort(
  raw: string | undefined,
  fallback: number,
  name = 'PORT',
): number {
  if (raw === undefined || raw.trim() === '') {
    return assertValidPort(fallback, name);
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${name} debe ser un entero entre 1 y 65535`);
  }
  return assertValidPort(Number(trimmed), name);
}

function assertValidPort(port: number, name: string): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} debe ser un entero entre 1 y 65535`);
  }
  return port;
}
