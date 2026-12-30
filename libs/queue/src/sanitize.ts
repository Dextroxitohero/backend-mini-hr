/** Máximo de caracteres del motivo de fallo que se guarda en logs y DLQ. */
export const MAX_FAILED_REASON_LENGTH = 500;

/** Marcador que sustituye a un valor secreto. */
export const REDACTED = '***';

/**
 * Tope de lo que se examina antes de redactar: acota el coste del recorrido
 * ante mensajes enormes. El resultado final se trunca a
 * `MAX_FAILED_REASON_LENGTH`, muy por debajo.
 */
const MAX_SCANNED_LENGTH = 4_096;

// Sin ReDoS (BE-01-FIX-05): una expresión como `[\w.-]*token[\w.-]*` reintenta
// cada inicio y cada reparto posible (coste cúbico con `tokentoken...`). Aquí el
// texto se recorre por tramos, de izquierda a derecha, y cada expresión se
// aplica una vez por tramo, anclada o sin cuantificadores que se solapen.

// Fin del token de una URL: el userinfo no cruza espacios, comillas ni `<>`.
const URL_TOKEN_END = /[\s"'<>]/g;
const SCHEME_CHAR = /[a-z0-9+.-]/i;

// Clave sensible dentro de un tramo `[\w.-]+`: `password`, `REDIS_PASSWORD`, `api-key`...
const SECRET_WORD =
  /password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|cookie/i;
// Entre clave y valor: `=`, `: `, `":` o `\":` (JSON escapado).
const KEY_SEPARATOR = /(?:\\*["'])?\s*[=:]\s*/y;
// Un valor entre comillas se consume hasta la comilla de cierre (o hasta el
// final si no se cierra): `password: "frase con espacios"` → `password: "***"`.
// En JSON escapado (`\"password\":\"x\"`, a cualquier profundidad) el cierre es
// una comilla con las mismas barras que la de apertura.
const SECRET_VALUE =
  /"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|(\\+["'])[\s\S]*?(?:(?<!\\)\1|$)|(?:(?:bearer|basic)\s+)?[^\s"'&,;]+/iy;

// Esquemas de autorización sueltos: `Bearer abc.def`, `Basic dXNlcjpw`.
const AUTH_SCHEME = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

// Inicio de un JWT (`eyJ...`) dentro de un segmento entre puntos.
const JWT_HEADER = /\beyJ[\w-]{4}/;

// Nombre de error: identificador simple; cualquier otra cosa no se registra.
const ERROR_NAME = /^[A-Za-z_$][\w$.]{0,63}$/;

/**
 * `scheme://user:pass@host` → `scheme://***@host` (Redis, SMTP, Postgres,
 * HTTP...). Coste lineal en la práctica: cada token se examina una vez por
 * `://` que contenga.
 */
function redactUrlUserinfo(text: string): string {
  let out = '';
  let copied = 0;
  let tokenEnd = 0;
  let sep = text.indexOf('://');
  while (sep !== -1) {
    const start = sep + 3;
    if (start > tokenEnd) {
      URL_TOKEN_END.lastIndex = start;
      tokenEnd = URL_TOKEN_END.exec(text)?.index ?? text.length;
    }
    const token = text.slice(start, tokenEnd);
    const at = isHttp(text, sep, copied)
      ? httpUserinfoEnd(token)
      : // Hasta la ÚLTIMA `@` del token (contraseñas sin codificar con `@`,
        // `/`, `?` o `#`). Puede redactar de más en URLs con `@` en la ruta
        // o la query: preferible a filtrar.
        token.lastIndexOf('@');
    if (at !== -1) {
      out += `${text.slice(copied, start)}${REDACTED}`;
      copied = start + at;
    }
    sep = text.indexOf('://', at === -1 ? start : copied);
  }
  return out + text.slice(copied);
}

/** ¿El esquema que termina en `sep` es exactamente `http` o `https`? */
function isHttp(text: string, sep: number, from: number): boolean {
  let start = sep;
  while (start > from && SCHEME_CHAR.test(text[start - 1])) start -= 1;
  // Un esquema empieza por letra: `-https` es `https`.
  return /^[^a-z]*https?$/i.test(text.slice(start, sep));
}

/**
 * Índice de la `@` que cierra el userinfo de una URL HTTP(S), o -1. `token` es
 * lo que sigue a `://`. Una `@` tras `?` o `#` puede ser un correo en la query,
 * así que solo se llega hasta la última `@` del token si:
 * - `?`/`#` aparece antes de cualquier `/` (`u:1234?clave@h`, `tok?en@h`).
 *   También redacta `host?email=a@b`, que es indistinguible: preferible a filtrar;
 * - hay un `:` seguido de algo que no es un puerto (`usuario:clave/x?y@h`), o
 * - parece un puerto (`u:1234/x?y@h`), pero entre `?`/`#` y la `@` no hay `=`.
 * Si no (`host:8080/x?email=a@b`), solo cuenta una `@` anterior a `?`/`#`.
 *
 * Fugas que se aceptan por ambiguas: token sin `:` con `/` antes de `?`
 * (`tok/en?x@h`, igual que `host/ruta?a@b`) y clave que empieza como un puerto
 * y contiene `/`, `?` y `=`.
 */
function httpUserinfoEnd(token: string): number {
  const last = token.lastIndexOf('@');
  if (last === -1) return -1;
  const authority = /^[^/?#]*/.exec(token)?.[0] ?? '';
  const next = token.charAt(authority.length);
  if (next === '?' || next === '#') return last;
  // `usuario:clave`; `[` descarta un host IPv6.
  const user = /^[^@:[]*:/.exec(authority)?.[0];
  if (user !== undefined && !/^\d{1,5}$/.test(authority.slice(user.length))) {
    return last;
  }
  // Usuario con `@` (`persona@dominio:clave/x?y@h`): el `:` va tras la `@`.
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  if (/^[^[:]*:(?!\d{0,5}$)/.test(host)) return last;

  const query = token.search(/[?#]/);
  if (query === -1) return last;
  if (user !== undefined && last > query) {
    if (!token.slice(query, last).includes('=')) return last;
  }
  return token.slice(0, query).lastIndexOf('@');
}

/** `password=x`, `REDIS_PASSWORD: x`, `"token":"x"`, `Authorization: Bearer x`. */
function redactKeyValues(text: string): string {
  const words = /[\w.-]+/g;
  let out = '';
  let copied = 0;
  for (let word = words.exec(text); word; word = words.exec(text)) {
    if (!SECRET_WORD.test(word[0])) continue;
    KEY_SEPARATOR.lastIndex = words.lastIndex;
    if (!KEY_SEPARATOR.test(text)) continue;
    const valueStart = KEY_SEPARATOR.lastIndex;
    SECRET_VALUE.lastIndex = valueStart;
    const value = SECRET_VALUE.exec(text);
    if (!value) continue;
    const quote = value[1] ?? /^["']/.exec(value[0])?.[0] ?? '';
    out += `${text.slice(copied, valueStart)}${quote}${REDACTED}${quote}`;
    copied = SECRET_VALUE.lastIndex;
    words.lastIndex = copied;
  }
  return out + text.slice(copied);
}

/** JWT (`eyJ...`.`...`.`...`) aunque no vaya precedido de una clave. */
function redactJwts(text: string): string {
  return text.replace(/[\w.-]+/g, (run) => {
    const parts = run.split('.');
    const out: string[] = [];
    for (let i = 0; i < parts.length; i += 1) {
      const header =
        i + 2 < parts.length && parts[i + 1].length >= 4
          ? parts[i].search(JWT_HEADER)
          : -1;
      if (header === -1) {
        out.push(parts[i]);
      } else {
        out.push(parts[i].slice(0, header) + REDACTED);
        i += 2; // Carga y firma.
      }
    }
    return out.join('.');
  });
}

/**
 * Quita credenciales de un texto libre (mensaje de error): userinfo de URLs,
 * pares clave/valor con claves sensibles, esquemas `Bearer`/`Basic` y JWT.
 * No trunca. No cubre contraseñas con espacios sin comillas
 * (`password=a b c` solo redacta `a`).
 */
export function redactSecrets(text: string): string {
  return redactJwts(
    redactKeyValues(redactUrlUserinfo(text)).replace(
      AUTH_SCHEME,
      `$1 ${REDACTED}`,
    ),
  );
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
