/** Máximo de caracteres del motivo de fallo que se guarda en logs y DLQ. */
export const MAX_FAILED_REASON_LENGTH = 500;

/** Marcador que sustituye a un valor secreto. */
export const REDACTED = '***';

/**
 * Tope de lo que se examina antes de redactar: acota el coste del recorrido
 * ante mensajes enormes. Lo que el corte deja a medias lo quita
 * `dropLastToken`. El resultado final se trunca a `MAX_FAILED_REASON_LENGTH`,
 * muy por debajo.
 */
const MAX_SCANNED_LENGTH = 4_096;

// Sin ReDoS (BE-01-FIX-05): una expresión como `[\w.-]*token[\w.-]*` reintenta
// cada inicio y cada reparto posible (coste cúbico con `tokentoken...`). Aquí el
// texto se recorre por tramos, de izquierda a derecha, y cada expresión se
// aplica una vez por tramo, anclada o sin cuantificadores que se solapen.

// Fin del token de una URL: el userinfo no cruza espacios, comillas ni `<>`.
const URL_TOKEN_END = /[\s"'<>]/g;
const TOKEN_BOUNDARY = new RegExp(URL_TOKEN_END.source);
const SCHEME_CHAR = /[a-z0-9+.-]/i;

// Clave sensible dentro de un tramo `[\w.-]+`: `password`, `REDIS_PASSWORD`, `api-key`...
const SECRET_WORD =
  /password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credential|cookie/i;
// Entre clave y valor: `=`, `: `, `":` o `\":` (JSON escapado).
const KEY_SEPARATOR = /(?:\\*["'])?\s*[=:]\s*/y;
// Un valor entre comillas se consume hasta la comilla de cierre (o hasta el
// final si no se cierra): `password: "frase con espacios"` → `password: "***"`.
// Una `\` ante un salto de línea (o al final) también cuenta como sin cerrar.
// En JSON escapado (`\"password\":\"x\"`, a cualquier profundidad) el cierre es
// una comilla con las mismas barras que la de apertura.
const SECRET_VALUE =
  /"(?:\\.|[^"\\])*(?:"|$|\\[\s\S]*)|'(?:\\.|[^'\\])*(?:'|$|\\[\s\S]*)|(\\+["'])[\s\S]*?(?:(?<!\\)\1|$)|(?:(?:bearer|basic)\s+)?[^\s"'&,;]+/iy;

// Esquemas de autorización sueltos: `Bearer abc.def`, `Basic dXNlcjpw`.
const AUTH_SCHEME = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi;

// Inicio de un JWT (`eyJ...`) dentro de un segmento entre puntos.
const JWT_HEADER = /\beyJ[\w-]{4}/;

// Nombre de error: identificador simple; cualquier otra cosa no se registra.
const ERROR_NAME = /^[A-Za-z_$][\w$.]{0,63}$/;

/**
 * Dado el tramo `[a-z0-9+.-]*` que precede a `://` (con el carácter anterior) y
 * el token que lo sigue, índice en el token de la `@` que cierra el userinfo, o
 * -1 si no hay nada que redactar.
 */
type UserinfoEnd = (scheme: string, token: string) => number;

/**
 * `scheme://user:pass@host` → `scheme://***@host` según `endOf`. Coste lineal
 * en la práctica: cada token se examina una vez por `://` que contenga.
 */
function redactUserinfo(text: string, endOf: UserinfoEnd): string {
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
    let scheme = sep;
    while (scheme > 0 && SCHEME_CHAR.test(text[scheme - 1])) scheme -= 1;
    const at = endOf(
      text.slice(Math.max(scheme - 1, 0), sep),
      text.slice(start, tokenEnd),
    );
    if (at !== -1) {
      out += `${text.slice(copied, start)}${REDACTED}`;
      copied = start + at;
    }
    sep = text.indexOf('://', at === -1 ? start : copied);
  }
  return out + text.slice(copied);
}

/** Esquema a principio de palabra (`url_redis` no lo es) o `undefined`. */
function schemeName(scheme: string): string | undefined {
  return /\b[a-z][a-z0-9+.-]*$/i.exec(scheme)?.[0];
}

const HTTP = /^https?$/i;

// Redis, SMTP, Postgres...: hasta la ÚLTIMA `@` del token (contraseñas sin
// codificar con `@`, `/`, `?` o `#`). Puede redactar de más en URLs con `@` en
// la ruta o la query: preferible a filtrar.
const genericUserinfoEnd: UserinfoEnd = (scheme, token) => {
  const name = schemeName(scheme);
  return name === undefined || HTTP.test(name) ? -1 : token.lastIndexOf('@');
};

// HTTP(S): una `@` tras `?` o `#` suele ser un correo en la query, no una
// credencial. Solo se cruza `?`/`#` si la autoridad es `usuario:clave`, es
// decir, si lo que sigue a `:` no es un puerto (`host:8080/x?email=a@b`).
const httpUserinfoEnd: UserinfoEnd = (scheme, token) => {
  if (!HTTP.test(schemeName(scheme) ?? '')) return -1;
  if (/^[^/?#@:[]*:(?!\d{1,5}[/?#])/.test(token)) return token.lastIndexOf('@');
  const query = token.search(/[?#]/);
  return (query === -1 ? token : token.slice(0, query)).lastIndexOf('@');
};

/**
 * Userinfo que las reglas anteriores no reconocen por ambiguo. Se aplica al
 * FINAL, sobre texto con las claves sensibles ya redactadas: así solo puede
 * quitar más texto. Antes de ellas, en `host?password=p@ss` borraría
 * `password=` y dejaría a la vista `ss`.
 *
 * - Esquema pegado a otra palabra (`url_redis://u:clave@h`).
 * - HTTP(S), hasta la última `@` si:
 *   - `?`/`#` aparece antes de cualquier `/` (`u:1234?clave@h`, `tok?en@h`).
 *     También redacta `host?email=a@b`, que es indistinguible;
 *   - el usuario lleva `@` (`persona@dominio:clave/x?y@h`), o
 *   - parece un puerto (`u:1234/x?y@h`), pero entre `?`/`#` y la `@` no hay `=`.
 *
 * Fugas que se aceptan por ambiguas: token sin `:` con `/` antes de `?`
 * (`tok/en?x@h`, igual que `host/ruta?a@b`), clave que empieza como un puerto y
 * contiene `/`, `?` y `=`, y lo que precede a una clave sensible que absorbe la
 * `@` (`u:1234?token=x@h`, igual que `host:8080?token=x@h`).
 */
const ambiguousUserinfoEnd: UserinfoEnd = (scheme, token) => {
  const name = schemeName(scheme) ?? /[a-z][a-z0-9+.-]*$/i.exec(scheme)?.[0];
  if (name === undefined) return -1;
  const last = token.lastIndexOf('@');
  if (last === -1 || !HTTP.test(name)) return last;

  const query = token.search(/[?#]/);
  if (query === -1) return last;
  const authority = /^[^/?#]*/.exec(token)?.[0] ?? '';
  if (query === authority.length) return last;
  const host = authority.slice(authority.lastIndexOf('@') + 1);
  if (/^[^[:]*:(?!\d{0,5}$)/.test(host)) return last;
  const portLike = /^[^@:[]*:/.test(authority);
  return portLike && last > query && !token.slice(query, last).includes('=')
    ? last
    : -1;
};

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
  let out = redactUserinfo(text, genericUserinfoEnd);
  out = redactUserinfo(out, httpUserinfoEnd);
  out = redactKeyValues(out).replace(AUTH_SCHEME, `$1 ${REDACTED}`);
  out = redactJwts(out);
  return redactUserinfo(out, ambiguousUserinfoEnd);
}

/**
 * Quita el último token de un texto cortado y YA redactado (BE-01-FIX-06):
 * puede ser una credencial partida que ninguna regla reconoce (`redis://u:clave`
 * sin su `@`, un JWT sin firma, `Bearer abc`). Se quita siempre, aunque el corte
 * caiga justo al final del token.
 *
 * Va después de redactar porque el valor de una clave sensible puede abarcar
 * varios tokens (`redis://u:clave?token=Bearer abc&x@h`): al redactarlo se unen,
 * y la `@` del último sirve para ocultar la clave del primero. Los espacios
 * finales se quitan antes por lo mismo: el corte puede caer tras `Bearer `.
 *
 * Se recorre hacia atrás: `/[^\s"'<>]*$/` sería cuadrática.
 */
function dropLastToken(text: string): string {
  let end = text.trimEnd().length;
  while (end > 0 && !TOKEN_BOUNDARY.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

/** Trunca un texto ya redactado sin partir un `***`, aunque haya varios seguidos. */
function truncateRedacted(text: string): string {
  const end = MAX_FAILED_REASON_LENGTH;
  if (text[end] !== '*') return text.slice(0, end);
  let run = end;
  while (run > 0 && text[run - 1] === '*') run -= 1;
  return text.slice(0, end - ((end - run) % REDACTED.length));
}

export interface SanitizedError {
  readonly errorName: string;
  /** Mensaje sin credenciales, truncado y sin stack trace. */
  readonly failedReason: string;
}

/**
 * Error apto para logs y DLQ: acota la entrada, redacta, quita la credencial
 * que el corte pudo partir y después trunca. `…` indica que falta texto. Nunca
 * incluye el stack (revela rutas y datos).
 */
export function sanitizeError(error: unknown): SanitizedError {
  const err = error instanceof Error ? error : new Error(String(error));
  const rawMessage = typeof err.message === 'string' ? err.message : '';
  const cut = rawMessage.length > MAX_SCANNED_LENGTH;
  const redacted = redactSecrets(rawMessage.slice(0, MAX_SCANNED_LENGTH));
  const message = cut ? dropLastToken(redacted) : redacted;
  return {
    errorName:
      typeof err.name === 'string' && ERROR_NAME.test(err.name)
        ? err.name
        : 'Error',
    failedReason:
      cut || message.length > MAX_FAILED_REASON_LENGTH
        ? `${truncateRedacted(message)}…`
        : message,
  };
}
