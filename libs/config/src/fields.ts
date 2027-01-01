/**
 * Descriptores de variables de entorno.
 *
 * Reglas:
 * - Un campo sin `default` es obligatorio.
 * - Los secretos nunca aceptan `default` (no existe la opción en su tipo) y
 *   sus valores jamás aparecen en mensajes de error.
 * - Los mensajes de error tampoco incluyen el valor recibido de campos no
 *   secretos: se describe la regla incumplida, no el contenido.
 */
export class FieldError extends Error {}

export interface FieldSpec<T, R extends boolean = boolean> {
  readonly description: string;
  readonly secret: boolean;
  /** Valor por defecto documentable; `undefined` si el campo es obligatorio u opcional sin default. */
  readonly defaultValue: T | undefined;
  /** Si es `false`, la ausencia del valor no es error y el campo vale `undefined`. */
  readonly required: R;
  parse(raw: string): T;
}

type FieldOptions<T> = { description: string; default?: T };

function normalize(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function readField<T>(
  spec: FieldSpec<T, boolean>,
  raw: string | undefined,
): T | undefined {
  const value = normalize(raw);
  if (value === undefined) {
    if (spec.defaultValue !== undefined) return spec.defaultValue;
    if (spec.required)
      throw new FieldError('es obligatoria y no está definida');
    return undefined;
  }
  return spec.parse(value);
}

/** Puerto TCP entero en 1..65535. */
export function port(options: FieldOptions<number>): FieldSpec<number, true> {
  const check = (n: number): number => {
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw new FieldError('debe ser un entero entre 1 y 65535');
    }
    return n;
  };
  if (options.default !== undefined) check(options.default);
  return {
    description: options.description,
    secret: false,
    required: true,
    defaultValue: options.default,
    parse(raw) {
      if (!/^\d+$/.test(raw)) {
        throw new FieldError('debe ser un entero entre 1 y 65535');
      }
      return check(Number(raw));
    },
  };
}

/** Entero en [min, max] (límites, timeouts, conteos). */
export function integer(
  options: FieldOptions<number> & { min: number; max: number },
): FieldSpec<number, true> {
  const message = `debe ser un entero entre ${options.min} y ${options.max}`;
  const check = (n: number): number => {
    if (!Number.isSafeInteger(n) || n < options.min || n > options.max) {
      throw new FieldError(message);
    }
    return n;
  };
  if (options.default !== undefined) check(options.default);
  return {
    description: options.description,
    secret: false,
    required: true,
    defaultValue: options.default,
    parse(raw) {
      if (!/^-?\d+$/.test(raw)) throw new FieldError(message);
      return check(Number(raw));
    },
  };
}

/** Uno de los valores permitidos (comparación exacta). */
export function oneOf<const V extends readonly string[]>(
  values: V,
  options: FieldOptions<V[number]>,
): FieldSpec<V[number], true> {
  return {
    description: options.description,
    secret: false,
    required: true,
    defaultValue: options.default,
    parse(raw) {
      if (!isOneOf(values, raw)) {
        throw new FieldError(`debe ser uno de: ${values.join(', ')}`);
      }
      return raw;
    },
  };
}

/** URL absoluta con protocolo permitido. No admite credenciales embebidas (usa `secretUrl`). */
export function url(
  options: FieldOptions<string> & { protocols: readonly string[] },
): FieldSpec<string, true> {
  return {
    description: options.description,
    secret: false,
    required: true,
    defaultValue: options.default,
    parse(raw) {
      const parsed = parseUrl(raw, options.protocols);
      if (parsed.username || parsed.password) {
        throw new FieldError(
          'no debe contener credenciales; decláralas como secreto',
        );
      }
      return raw;
    },
  };
}

const PLACEHOLDER =
  /^(changeme|change[-_]?me|secret|password|passw(or)?d|example|test|todo|x+|\*+|<.*>|\$\{.*\})$/i;
const PLACEHOLDER_FRAGMENT = /(change[-_]?me|replace[-_]?me|your[-_]?secret)/i;

function assertNotPlaceholder(raw: string): void {
  if (PLACEHOLDER.test(raw) || PLACEHOLDER_FRAGMENT.test(raw)) {
    throw new FieldError('parece un valor de ejemplo; define un secreto real');
  }
}

/** Secreto opaco (token, clave). Obligatorio, sin default, longitud mínima. */
export function secret(options: {
  description: string;
  minLength?: number;
}): FieldSpec<string, true> {
  const minLength = options.minLength ?? 32;
  return {
    description: options.description,
    secret: true,
    required: true,
    defaultValue: undefined,
    parse(raw) {
      assertNotPlaceholder(raw);
      if (raw.length < minLength) {
        throw new FieldError(`debe tener al menos ${minLength} caracteres`);
      }
      return raw;
    },
  };
}

/** URL que puede incluir credenciales (p. ej. cadena de conexión). Se trata como secreto. */
export function secretUrl(options: {
  description: string;
  protocols: readonly string[];
}): FieldSpec<string, true> {
  return {
    description: options.description,
    secret: true,
    required: true,
    defaultValue: undefined,
    parse(raw) {
      assertNotPlaceholder(raw);
      parseUrl(raw, options.protocols);
      return raw;
    },
  };
}

/**
 * Clave de API de Resend (`re_...`). Opcional en el esquema: si es obligatoria
 * depende del ambiente (`resolveEmailSettings`). Si se define, su formato se
 * valida siempre; al ser ASCII sin espacios, es segura como cabecera HTTP.
 */
export function resendApiKey(options: {
  description: string;
}): FieldSpec<string, false> {
  return {
    description: options.description,
    secret: true,
    required: false,
    defaultValue: undefined,
    parse(raw) {
      assertNotPlaceholder(raw);
      if (!/^re_[A-Za-z0-9_-]{20,200}$/.test(raw)) {
        throw new FieldError('no tiene el formato de una clave de Resend');
      }
      return raw;
    },
  };
}

/** Svix genera secretos de 24 bytes o más. */
const WEBHOOK_SECRET_MIN_BYTES = 24;

/**
 * Secreto de firma de un webhook de Svix (`whsec_` y la clave en base64).
 * Opcional en el esquema: sin él, la ruta responde 503. Si se define, su formato
 * se valida siempre; una clave mal copiada rechazaría todos los avisos.
 */
export function webhookSecret(options: {
  description: string;
}): FieldSpec<string, false> {
  return {
    description: options.description,
    secret: true,
    required: false,
    defaultValue: undefined,
    parse(raw) {
      assertNotPlaceholder(raw);
      const key = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(raw)?.[1] ?? '';
      const bytes = Buffer.from(key, 'base64');
      if (
        bytes.length < WEBHOOK_SECRET_MIN_BYTES ||
        bytes.toString('base64') !== key
      ) {
        throw new FieldError(
          'debe ser "whsec_" seguido de una clave en base64 de al menos 24 bytes',
        );
      }
      return raw;
    },
  };
}

const SENDER_NAME = /^[^\p{C}<>@",;:\\]{1,100}$/u;
const SENDER_LOCAL_PART = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function isSenderAddress(address: string): boolean {
  const parts = address.split('@');
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  const labels = domain.split('.');
  return (
    SENDER_LOCAL_PART.test(local) &&
    domain.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) => DOMAIN_LABEL.test(label))
  );
}

/** Remitente de correo: `usuario@dominio` o `Nombre <usuario@dominio>`. */
export function emailSender(options: {
  description: string;
}): FieldSpec<string, false> {
  return {
    description: options.description,
    secret: false,
    required: false,
    defaultValue: undefined,
    parse(raw) {
      const open = raw.indexOf('<');
      const valid =
        open === -1
          ? isSenderAddress(raw)
          : raw.endsWith('>') &&
            SENDER_NAME.test(raw.slice(0, open).trim()) &&
            isSenderAddress(raw.slice(open + 1, -1));
      if (!valid) {
        throw new FieldError(
          'debe ser "usuario@dominio" o "Nombre <usuario@dominio>"',
        );
      }
      return raw;
    },
  };
}

/**
 * Zona horaria del proceso. Política de servidores en UTC (spec 01-foundation,
 * regla 5): si `TZ` está definida debe ser UTC. Ausente es válido.
 */
export function utcTimeZone(): FieldSpec<'UTC' | 'Etc/UTC', false> {
  const allowed = ['UTC', 'Etc/UTC'] as const;
  return {
    description: 'Zona horaria del proceso; si se define debe ser UTC.',
    secret: false,
    required: false,
    defaultValue: undefined,
    parse(raw) {
      if (!(allowed as readonly string[]).includes(raw)) {
        throw new FieldError('debe ser UTC (servidores en UTC)');
      }
      return raw as 'UTC' | 'Etc/UTC';
    },
  };
}

function isOneOf<const V extends readonly string[]>(
  values: V,
  raw: string,
): raw is V[number] {
  return (values as readonly string[]).includes(raw);
}

function parseUrl(raw: string, protocols: readonly string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new FieldError('debe ser una URL absoluta válida');
  }
  const protocol = parsed.protocol.replace(/:$/, '');
  if (!protocols.includes(protocol)) {
    throw new FieldError(`debe usar protocolo ${protocols.join(' o ')}`);
  }
  return parsed;
}
