import { REDACTED, redactText } from './redact-text';

export { REDACTED };

/**
 * Claves cuyo valor nunca se registra (sin mayúsculas y por fragmento):
 * contraseñas, secretos, tokens, cookies, cabeceras de auth, cadenas de
 * conexión, biometría y firmas.
 */
const SENSITIVE_FRAGMENT =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|credential|private[-_]?key|session|(database|redis)[-_]?url|biometr|signature|svix/i;

/**
 * Siglas sensibles. Solo cuentan al principio o al final de una palabra de la
 * clave: por fragmento, `footprint` y `rootPath` contienen `otp`, `recurPayment`
 * contiene `curp`, `transSize` contiene `nss` y `recordsNumber` contiene `dsn`.
 */
const SENSITIVE_ACRONYM =
  /^(otp|dsn|curp|rfc|nss|clabe)|(otp|dsn|curp|rfc|nss|clabe)$/i;

/** Objetos de autenticación, en los que `code` es un código de un solo uso. */
const AUTH_WORD = /^(auth|oauth2?|authentication|login|signin|mfa|2fa|totp)$/i;

const MAX_DEPTH = 6;
/** Máximo de elementos por arreglo y de claves por objeto. */
export const MAX_ITEMS = 100;

/** `userRFC_code` → `user`, `RFC`, `code`. */
function wordsOf(key: string): string[] {
  return key.split(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/);
}

export function isSensitiveKey(key: string): boolean {
  return (
    SENSITIVE_FRAGMENT.test(key) ||
    wordsOf(key).some((word) => SENSITIVE_ACRONYM.test(word))
  );
}

/** Campos registrados de un error; `cause` y `errors` solo si existen. */
function errorFields(error: Error): Record<string, unknown> {
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    ...(error.cause !== undefined && { cause: error.cause }),
    ...(error instanceof AggregateError && { errors: error.errors }),
  };
}

function hasToJson(value: object): value is { toJSON: () => unknown } {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function';
}

/**
 * Copia profunda apta para logs: sin valores de claves sensibles, sin
 * credenciales dentro de los textos y con profundidad, longitud y número de
 * elementos acotados. No modifica el original. Un objeto ya visitado sale como
 * `[Circular]`. Lanza solo si lanza un getter o un `toJSON` del valor.
 */
export function redact(value: unknown): unknown {
  return copy(value, 0, new WeakSet(), false);
}

function copy(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  inAuth: boolean,
): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  // JSON no los representa; una función `toJSON` propia, además, se ejecutaría
  // al serializar y su resultado saldría sin redactar.
  if (typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return value;
  // Un binario puede ser una plantilla biométrica o una clave.
  if (ArrayBuffer.isView(value)) return `[Binary: ${value.byteLength} bytes]`;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  seen.add(value);

  if (Array.isArray(value)) {
    const items = value
      .slice(0, MAX_ITEMS)
      .map((item) => copy(item, depth + 1, seen, inAuth));
    const extra = value.length - MAX_ITEMS;
    if (extra > 0) items.push(`[truncado: ${extra} elementos]`);
    return items;
  }

  const isError = value instanceof Error;
  if (!isError && hasToJson(value)) {
    const json = value.toJSON();
    if (json !== value) return copy(json, depth + 1, seen, inAuth);
  }

  const source = (isError ? errorFields(value) : value) as Record<
    string,
    unknown
  >;
  const keys = Object.keys(source);
  const entries = keys.slice(0, MAX_ITEMS).map((key): [string, unknown] => {
    const sensitive = isSensitiveKey(key) || (inAuth && /^code$/i.test(key));
    const item = sensitive
      ? REDACTED
      : copy(
          source[key],
          depth + 1,
          seen,
          wordsOf(key).some((word) => AUTH_WORD.test(word)),
        );
    return [redactText(key), item];
  });
  const extra = keys.length - MAX_ITEMS;
  if (extra > 0) entries.push(['[truncado]', `${extra} claves`]);
  // `fromEntries` crea propiedades propias: una clave `__proto__` no toca el
  // prototipo de la copia.
  return Object.fromEntries(entries);
}
