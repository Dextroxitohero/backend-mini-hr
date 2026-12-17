/** Marcador que reemplaza valores sensibles en logs. */
export const REDACTED = '[REDACTED]';

/**
 * Claves cuyo valor nunca se registra (comparación sin mayúsculas y por
 * fragmento): contraseñas, secretos, tokens, cookies, cabeceras de auth,
 * OTP, cadenas de conexión.
 */
const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|otp|credential|private[-_]?key|session|(database|redis)[-_]?url|dsn/i;

const MAX_DEPTH = 6;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key);
}

function serializeError(error: Error): Record<string, unknown> {
  return { name: error.name, message: error.message, stack: error.stack };
}

/**
 * Copia profunda con valores sensibles reemplazados por `[REDACTED]`.
 * Soporta ciclos y limita la profundidad.
 */
export function redact(
  value: unknown,
  depth = 0,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  seen.add(value);

  if (value instanceof Error) {
    return redact(serializeError(value), depth + 1, seen);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(item, depth + 1, seen);
  }
  return out;
}
