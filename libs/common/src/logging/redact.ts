import { types } from 'node:util';
import {
  CREDENTIAL_HEADER,
  ENCODED_ENYE_PATTERN,
  REDACTED,
  redactText,
} from './redact-text';

export { REDACTED };

/**
 * Claves cuyo valor nunca se registra (sin mayúsculas ni tildes y por
 * fragmento): contraseñas, secretos, tokens, cookies, cabeceras de auth,
 * cadenas de conexión, biometría y firmas.
 */
const SENSITIVE_FRAGMENT =
  /pass(word)?|pwd|contraseni?a|secret|token|authorization|cookie|(api|private|access|signing|encryption)[-_. ]?key|credential|session|(database|redis)[-_. ]?url|biometr|huella|fingerprint|signature|svix/i;

/**
 * Siglas sensibles. Solo cuentan al principio o al final de una palabra de la
 * clave: por fragmento, `footprint` y `rootPath` contienen `otp`, `recurPayment`
 * contiene `curp`, `transSize` contiene `nss` y `recordsNumber` contiene `dsn`.
 * Dentro de una palabra en minúsculas (`smsotpcode`), solo ante un sufijo
 * conocido; `ootp` queda fuera por `root` y `foot`.
 */
const SENSITIVE_ACRONYM =
  /^(otp|dsn|curp|rfc|nss|clabe)|(otp|dsn|curp|rfc|nss|clabe)\d*$|((?<!o)otp|dsn|curp|rfc|nss|clabe)(code|codigo|value|valor|hash|number|numero)/i;

/**
 * `pin` y `nip` solo como palabra completa, en plural, numerados o pegados a un
 * prefijo o sufijo conocido (`userpin`, `pincode`): por fragmento, `spinner`,
 * `mapping` o `snippet` los contienen. `clave` no en `enclave` ni similares.
 */
const SENSITIVE_WORD =
  /^(user|usuario|employee|empleado|new|nuevo)?(pin|nip)(code|codigo|value|valor|hash|number|numero)?s?\d*$|^(?!(en|con|auto)claves?$).*clave/i;

/** Objetos de autenticación, en los que `code` es un código de un solo uso. */
const AUTH_WORD = /^(auth|oauth2?|authentication|login|signin|mfa|2fa|totp)$/i;

/** Arreglos de cabeceras: nombre y valor alternos, o parejas `[nombre, valor]`. */
const HEADER_LIST = /^(raw|request|response)?[-_]?(headers|trailers)$/i;

const MAX_DEPTH = 6;
/** Máximo de elementos por arreglo y de claves por objeto. */
export const MAX_ITEMS = 100;
/** Máximo de bytes (UTF-8) de una línea de log, sin el salto final. */
export const MAX_LINE_BYTES = 256 * 1_024;
// Para las marcas de truncado (una por nivel abierto) y los campos fijos.
const RESERVED_BYTES = 1_024;

/** Bytes que aún caben en la línea; se comparte entre todos sus campos. */
export class LineBudget {
  private left = MAX_LINE_BYTES - RESERVED_BYTES;

  get spent(): boolean {
    return this.left <= 0;
  }

  /** Descuenta `bytes`. Si no caben, da la línea por llena. */
  take(bytes: number): boolean {
    const fits = bytes <= this.left;
    this.left = fits ? this.left - bytes : 0;
    return fits;
  }
}

/** Bytes de un valor simple ya serializado, con su coma. */
function jsonBytes(value: unknown): number {
  // `undefined` no tiene JSON; dentro de un arreglo sale como `null`.
  return Buffer.byteLength(JSON.stringify(value) ?? 'null') + 1;
}

/**
 * `userRFC_code` → `user`, `RFC`, `code`. Una sigla seguida de otra palabra da
 * además sus partes: `SMSOTPCode` → `SMSOTPCode`, `SMSOTP`, `Code`. Se conserva
 * la entera porque en `OTPcode` el corte caería en `OT` + `Pcode`.
 */
function wordsOf(key: string): string[] {
  return key
    .split(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/)
    .flatMap((word) => [word, ...word.split(/(?<=[A-Z])(?=[A-Z][a-z])/)]);
}

/** `name`, con tantos `_` delante como hagan falta para no estar en `used`. */
export function freeName(
  name: string,
  used: { has(name: string): boolean },
): string {
  let free = name;
  while (used.has(free)) free = `_${free}`;
  return free;
}

export function isSensitiveKey(key: string): boolean {
  // `contraseña` y `contrase%C3%B1a` → `contrasena`, `biométrico` → `biometrico`.
  const plain = key
    .replace(ENCODED_ENYE_PATTERN, 'n')
    .normalize('NFD')
    .replace(/\p{M}/gu, '');
  return (
    SENSITIVE_FRAGMENT.test(plain) ||
    wordsOf(plain).some(
      (word) => SENSITIVE_ACRONYM.test(word) || SENSITIVE_WORD.test(word),
    )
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

/** Tamaño de un binario, también ya convertido por `Buffer.toJSON()`. */
function binarySize(value: object): number | undefined {
  if (ArrayBuffer.isView(value)) return value.byteLength;
  const { type, data } = value as { type?: unknown; data?: unknown };
  return type === 'Buffer' && Array.isArray(data) ? data.length : undefined;
}

/**
 * Copia profunda apta para logs: sin valores de claves sensibles, sin
 * credenciales dentro de los textos y con profundidad, longitud, número de
 * elementos y tamaño total acotados. No modifica el original. Un objeto ya
 * visitado sale como `[Circular]`. Lanza solo si lanza un getter o un `toJSON`
 * del valor.
 */
export function redact(value: unknown, budget = new LineBudget()): unknown {
  return copy(value, 0, { seen: new WeakSet(), budget }, {});
}

interface CopyState {
  readonly seen: WeakSet<object>;
  readonly budget: LineBudget;
}

/** Qué es, por su clave, el objeto o arreglo que contiene el valor. */
interface Parent {
  readonly auth?: boolean;
  readonly headers?: boolean;
}

/** Valor simple, o una marca si ya no cabe en la línea. */
function leaf(value: unknown, { budget }: CopyState): unknown {
  if (budget.take(jsonBytes(value))) return value;
  return typeof value === 'string'
    ? `[truncado: ${value.length} caracteres]`
    : '[truncado]';
}

function copy(
  value: unknown,
  depth: number,
  state: CopyState,
  parent: Parent,
): unknown {
  if (typeof value === 'string') return leaf(redactText(value), state);
  if (typeof value === 'bigint') {
    return leaf(redactText(value.toString()), state);
  }
  // JSON no los representa; una función `toJSON` propia, además, se ejecutaría
  // al serializar y su resultado saldría sin redactar.
  if (typeof value === 'function' || typeof value === 'symbol') {
    return leaf(undefined, state);
  }
  if (value === null || typeof value !== 'object') return leaf(value, state);
  // `new String('x')` tiene una clave por carácter: se registra lo que envuelve.
  if (types.isBoxedPrimitive(value)) {
    const inner: unknown = value.valueOf();
    return copy(
      typeof inner === 'object' ? undefined : inner,
      depth,
      state,
      parent,
    );
  }
  // Un binario puede ser una plantilla biométrica o una clave.
  const size = binarySize(value);
  if (size !== undefined) return leaf(`[Binary: ${size} bytes]`, state);
  if (state.seen.has(value)) return leaf('[Circular]', state);
  if (depth >= MAX_DEPTH) return leaf('[MaxDepth]', state);
  state.seen.add(value);

  if (Array.isArray(value)) return copyArray(value, depth, state, parent);

  const isError = value instanceof Error;
  if (!isError && hasToJson(value)) {
    const json = value.toJSON();
    if (json !== value) return copy(json, depth + 1, state, parent);
  }
  return copyObject(
    (isError ? errorFields(value) : value) as Record<string, unknown>,
    depth,
    state,
    parent,
  );
}

/**
 * Si `name` es una cabecera cuyo valor va detrás en el arreglo. Fuera de un
 * arreglo de cabeceras solo cuentan las inequívocas: en `['password', 'email']`
 * hay nombres de campo.
 */
function isHeaderName(name: unknown, parent: Parent): boolean {
  return (
    typeof name === 'string' &&
    (CREDENTIAL_HEADER.test(name) ||
      (parent.headers === true && isSensitiveKey(name)))
  );
}

function copyArray(
  value: readonly unknown[],
  depth: number,
  state: CopyState,
  parent: Parent,
): unknown {
  if (!state.budget.take(3)) return '[truncado]';
  // Arreglo nuevo y simple: `slice` o `map` conservarían una subclase, y con
  // ella un `toJSON` que devolvería el original sin redactar.
  const items: unknown[] = [];
  const limit = Math.min(value.length, MAX_ITEMS);
  while (items.length < limit && !state.budget.spent) {
    const at = items.length;
    items.push(
      at % 2 === 1 && isHeaderName(value[at - 1], parent)
        ? leaf(REDACTED, state)
        : copy(value[at], depth + 1, state, parent),
    );
  }
  const extra = value.length - items.length;
  if (extra > 0) items.push(`[truncado: ${extra} elementos]`);
  return items;
}

function copyObject(
  source: Record<string, unknown>,
  depth: number,
  state: CopyState,
  parent: Parent,
): unknown {
  if (!state.budget.take(3)) return '[truncado]';
  const keys = Object.keys(source);
  const entries = new Map<string, unknown>();
  for (const key of keys.slice(0, MAX_ITEMS)) {
    // Dos claves distintas pueden quedar iguales al redactarlas.
    const name = freeName(redactText(key), entries);
    if (state.budget.spent || !state.budget.take(jsonBytes(name))) break;
    const sensitive =
      isSensitiveKey(key) || (parent.auth && /^code$/i.test(key));
    const item = sensitive
      ? leaf(REDACTED, state)
      : copy(source[key], depth + 1, state, {
          auth: wordsOf(key).some((word) => AUTH_WORD.test(word)),
          headers: HEADER_LIST.test(key),
        });
    entries.set(name, item);
  }
  const extra = keys.length - entries.size;
  if (extra > 0) {
    entries.set(freeName('[truncado]', entries), `${extra} claves`);
  }
  // `fromEntries` crea propiedades propias: una clave `__proto__` no toca el
  // prototipo de la copia.
  return Object.fromEntries(entries);
}
