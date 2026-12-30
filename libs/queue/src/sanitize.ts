/** Máximo de caracteres del motivo de fallo que se guarda en logs y DLQ. */
export const MAX_FAILED_REASON_LENGTH = 500;

/** Marcador que sustituye a un valor secreto. */
export const REDACTED = '***';

/**
 * Tope de lo que se examina antes de redactar: acota el coste de las
 * expresiones regulares ante mensajes enormes. El resultado final se trunca a
 * `MAX_FAILED_REASON_LENGTH`, muy por debajo.
 */
const MAX_SCANNED_LENGTH = 4_096;

// `scheme://user:pass@host` → `scheme://***@host` (Redis, SMTP, Postgres, HTTP...).
// El userinfo llega hasta la ÚLTIMA `@` del token (contraseñas sin codificar
// con `@`, `/`, `?` o `#`); no cruza espacios, comillas ni `<>`. Puede redactar
// de más en URLs con `@` en la ruta o la query: preferible a filtrar.
const URL_USERINFO = /\b((?!https?:)[a-z][a-z0-9+.-]*:\/\/)[^\s"'<>]*@/gi;

// HTTP(S): una `@` tras `?` o `#` suele ser un correo en la query, no una
// credencial. Solo se cruza `?`/`#` si la autoridad es `usuario:clave`, es
// decir, si lo que sigue a `:` no es un puerto (`host:8080/x?email=a@b`).
const HTTP_USERINFO =
  /\b(https?:\/\/)(?:[^\s"'<>/?#@:[]*:(?!\d{1,5}(?:[/?#]))[^\s"'<>]*|[^\s"'<>?#]*)@/gi;

// `password=x`, `REDIS_PASSWORD: x`, `"token":"x"`, `api-key=x`, `Authorization: Bearer x`.
// Un valor entre comillas se consume hasta la comilla de cierre (o hasta el
// final si no se cierra): `password: "frase con espacios"` → `password: "***"`.
// En JSON escapado (`\"password\":\"x\"`, a cualquier profundidad) el cierre es
// una comilla con las mismas barras que la de apertura.
const SECRET_KEY_VALUE =
  /([\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credentials?|cookie)[\w.-]*(?:\\*["'])?\s*[=:]\s*)(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|(\\+["'])[\s\S]*?(?:(?<!\\)\2|$)|(?:(?:bearer|basic)\s+)?[^\s"'&,;]+)/gi;

// Esquemas de autorización sueltos: `Bearer abc.def`, `Basic dXNlcjpw`.
const AUTH_SCHEME = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

// JWT (`eyJ...`.`...`.`...`) aunque no vaya precedido de una clave.
const JWT = /\beyJ[\w-]{4,}\.[\w-]{4,}\.[\w-]*/g;

// Nombre de error: identificador simple; cualquier otra cosa no se registra.
const ERROR_NAME = /^[A-Za-z_$][\w$.]{0,63}$/;

/**
 * Quita credenciales de un texto libre (mensaje de error): userinfo de URLs,
 * pares clave/valor con claves sensibles, esquemas `Bearer`/`Basic` y JWT.
 * No trunca.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(URL_USERINFO, `$1${REDACTED}@`)
    .replace(HTTP_USERINFO, `$1${REDACTED}@`)
    .replace(SECRET_KEY_VALUE, (match: string, key: string, open?: string) => {
      const quote = open ?? match.charAt(key.length);
      return quote.endsWith('"') || quote.endsWith("'")
        ? `${key}${quote}${REDACTED}${quote}`
        : `${key}${REDACTED}`;
    })
    .replace(AUTH_SCHEME, `$1 ${REDACTED}`)
    .replace(JWT, REDACTED);
}

export interface SanitizedError {
  readonly errorName: string;
  /** Mensaje sin credenciales, truncado y sin stack trace. */
  readonly failedReason: string;
}

/**
 * Error apto para logs y DLQ: primero redacta credenciales y después trunca
 * (truncar antes podría dejar media credencial sin reconocer). Nunca incluye
 * el stack (revela rutas y datos).
 */
export function sanitizeError(error: unknown): SanitizedError {
  const err = error instanceof Error ? error : new Error(String(error));
  const rawMessage = typeof err.message === 'string' ? err.message : '';
  const message = redactSecrets(rawMessage.slice(0, MAX_SCANNED_LENGTH));
  return {
    errorName:
      typeof err.name === 'string' && ERROR_NAME.test(err.name)
        ? err.name
        : 'Error',
    failedReason:
      message.length > MAX_FAILED_REASON_LENGTH
        ? `${message.slice(0, MAX_FAILED_REASON_LENGTH)}…`
        : message,
  };
}
