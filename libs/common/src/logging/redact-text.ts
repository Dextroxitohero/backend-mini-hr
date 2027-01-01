/** Marcador que reemplaza valores sensibles en logs. */
export const REDACTED = '[REDACTED]';

/** Máximo de caracteres de cada texto registrado (sin contar la marca). */
export const MAX_STRING_LENGTH = 8_192;

/**
 * Máximo de caracteres que se examinan. Muy por encima de lo que se registra;
 * acota el tiempo y evita agotar la pila del motor de expresiones (unos 6 MiB).
 */
export const MAX_SCANNED_LENGTH = 1_048_576;

// Sin ReDoS: cada expresión empieza en un literal y consume de una vez todo lo
// que examina, o falla al salir de un tramo que ningún otro inicio recorre. Las
// repeticiones que sí podrían solaparse (`(?:25){0,2}`) están acotadas.

// Código `%XX`, también codificado dos o tres veces (`%2520`).
const pct = (codes: string) => `%(?:25){0,2}(?:${codes})`;

// Principio de palabra. El `0` de `%20` o la `n` de un `\n` escrito con barra no
// forman parte de la palabra que sigue.
const START = `(?:(?<![a-z0-9])|(?<=${pct('[0-9a-f]{2}')}|\\\\[nrt]|\\\\u[0-9a-f]{4}))`;
// La condición va detrás del literal: así el motor busca primero el literal.
const word = (literal: string) => `${literal}(?<=${START}${literal})`;

// Entre el esquema y la credencial: espacios, `+`, `:`, `=`, comillas (también
// escapadas) y sus formas `%XX`.
const SCHEME_SEPARATOR = `(?:[\\s:=+"'\\\\]|${pct('20|09|0A|0D|22|27|2B|3A|3D')})+`;

// `Bearer <token>`, también `Bearer%20x`, `Bearer: x`, `Bearer \"x\"` y
// `bearer token: x`. Ante la duda se redacta: `bearer ausente` pierde una
// palabra, pero ningún token se escapa.
const BEARER = new RegExp(
  `(${word('bearer')}${SCHEME_SEPARATOR}(?:tokens?${SCHEME_SEPARATOR})?)[^\\s"',;<>(){}[\\]\\\\]+`,
  'gi',
);

const BASE64_CHAR = `(?:[\\w+/-]|${pct('2B|2F')})`;
const BASE64_PAD = `(?:=|${pct('3D')})`;

// `Basic <base64>`. `realm=` es el reto del servidor, no una credencial.
const BASIC = new RegExp(
  `(${word('basic')}${SCHEME_SEPARATOR})(?!realm=)(${BASE64_CHAR}{4,}${BASE64_PAD}{0,2})`,
  'gi',
);
// `basic auth`, `Basic plan`, `basic: 5000`: texto corriente.
const PLAIN_WORD = /^(?:[A-Z]?[a-z]+(?:-[a-z]+)*|[A-Z]+|\d+)$/;

// Firma de Svix `v1,<base64>`: larga o con relleno `=`, para no tocar `v1,v2`.
const SVIX_SIGNATURE = new RegExp(
  `${word('v1')}a?(?:,|${pct('2C')})(?:${BASE64_CHAR}{16,}${BASE64_PAD}{0,2}|${BASE64_CHAR}+${BASE64_PAD}{1,2})`,
  'gi',
);

// Clave sensible en un texto: `password`, `REDIS_PASSWORD`, `token_hash`,
// `svix-id`. Consume su palabra entera, así que `tokentoken...` se recorre una
// sola vez. El punto no forma parte de la palabra: `token.service.js:12:5` es
// una posición del stack.
const KEY =
  /(?:pass(?:word|wd|phrase|code)|pwd|contrase(?:ñ|n\u0303?)a|secret|token|credential|(?:api|access|private|signing|encryption)[-_. ]?key|svix[-_][a-z])[\w-]*/gi;
// Entre clave y valor: `=`, `: `, `":`, `\":`, `=>`, `%3D`.
const KEY_SEPARATOR = new RegExp(
  `(?:\\\\*["']|${pct('22|27')})?(?:[^\\S\\n]|%20)*(?:[:=]>?|${pct('3A|3D')})(?:[^\\S\\n]|%20)*`,
  'iy',
);
// Entre comillas, hasta su cierre (o el final); un objeto o arreglo, hasta su
// primer cierre; si no, hasta un espacio, comilla, `&`, `,` o `;`.
const KEY_VALUE =
  /(\\*["'])[\s\S]*?(?:(?<!\\)\1|$)|[{[][^}\]]*[}\]]?[^\s"'&,;]*|[^\s"'&,;]+/y;

const QUOTE = /\\*["']/y;

// URL con credenciales: `scheme://usuario:clave@host`. Una clave sin codificar
// puede llevar `@`, `/`, `?` o `#`, así que se llega hasta la última `@` aunque
// se pierda parte de la URL. Ninguna expresión pasa de la URL ni del siguiente
// `://`, así que cada tramo se recorre un número fijo de veces. Se respeta el
// `***` que ya dejó `sanitizeError` de `@app/queue`.
const URL_CHAR = `(?!://)[^\\s"'<>]`;
const PATH_CHAR = `(?!://)[^\\s"'<>?#]`;
const AUTHORITY = `[^\\s"'<>/?#]`;
const USERINFO = [
  // Con `:` y algo que no es un puerto detrás.
  `://(?!\\[)[^\\s"'<>/?#:]*:(?!\\d{0,5}(?:[\\s"'<>/?#]|$))(?:${URL_CHAR})*@`,
  // Solo un token, quizá con puerto (`https://token@host:443`): hasta la última
  // `@` anterior a la query, donde suele haber correos. No repite lo que ya
  // redactó la anterior.
  `://(?!\\*{3}@|\\[REDACTED\\]@)(?=${AUTHORITY}*@)(?:${PATH_CHAR})*@`,
  // `redis://:123/x@h` lleva clave; `http://h:80/@scope/x`, no.
  `(?<!https?)://[^\\s"'<>/?#:]*:\\d{0,5}/(?:${PATH_CHAR})*@`,
].map((source) => new RegExp(source, 'gi'));

// Inicio de un JWT: `eyJ` a principio de palabra (`surveyJob.run` no lo es), o
// una cabecera habitual (`alg`, `typ`, `kid`, `enc`) aunque vaya pegada a algo.
const JWT_START = /(?<![A-Za-z0-9])eyJ|eyJ(?:hbGci|0eXAi|raWQi|lbmMi)/;

/**
 * Redacta los JWT/JWE. Trabaja por tramos `[\w.-]+`: una expresión única como
 * `eyJ[\w-]+\.` volvería a recorrer el resto en cada `eyJ` de `eyJeyJeyJ...`.
 */
function redactJwts(text: string): string {
  if (!text.includes('eyJ')) return text;
  return text.replace(/[\w.-]+/g, (run) => {
    const start = run.search(JWT_START);
    if (start === -1) return run;
    // Los puntos finales son puntuación de la frase, no parte del token.
    let end = run.length;
    while (run[end - 1] === '.') end -= 1;
    if (run.lastIndexOf('.', end - 1) < start) return run;
    return run.slice(0, start) + REDACTED + run.slice(end);
  });
}

/** Una palabra corriente solo es credencial si decodifica a `usuario:clave`. */
function redactBasic(match: string, scheme: string, value: string): string {
  const plain =
    PLAIN_WORD.test(value) &&
    // Ningún base64 mide 4n+1.
    (value.length % 4 === 1 ||
      !Buffer.from(value, 'base64').toString('latin1').includes(':'));
  return plain ? match : scheme + REDACTED;
}

/** `password=x`, `"token":"x"`, `\"secret\":\"x y\"`, `svix-id: msg_x`. */
function redactKeyValues(text: string): string {
  let out = '';
  let copied = 0;
  KEY.lastIndex = 0;
  // `test` y no `replace`: la mayoría de las claves no llevan valor detrás.
  while (KEY.test(text)) {
    KEY_SEPARATOR.lastIndex = KEY.lastIndex;
    if (!KEY_SEPARATOR.test(text)) continue;
    const start = KEY_SEPARATOR.lastIndex;
    KEY_VALUE.lastIndex = start;
    if (!KEY_VALUE.test(text)) continue;
    QUOTE.lastIndex = start;
    const quote = QUOTE.test(text) ? text.slice(start, QUOTE.lastIndex) : '';
    out += text.slice(copied, start) + quote + REDACTED + quote;
    copied = KEY_VALUE.lastIndex;
    KEY.lastIndex = copied;
  }
  return copied === 0 ? text : out + text.slice(copied);
}

/** `scheme://usuario:clave@host` → `scheme://[REDACTED]@host`. */
function redactUserinfo(text: string): string {
  if (!text.includes('://')) return text;
  return USERINFO.reduce(
    (out, pattern) => out.replace(pattern, `://${REDACTED}@`),
    text,
  );
}

/**
 * Sustituye en un texto libre los fragmentos con forma de credencial y lo
 * recorta a `MAX_STRING_LENGTH`. Se recorta después de redactar: al revés, un
 * token partido por el corte dejaría de reconocerse.
 *
 * Las claves van antes que las URL: en `redis://u:c@h?password=a@b`, al revés,
 * la última `@` borraría `password=` y dejaría `b` a la vista.
 *
 * Si se examina solo el principio y, ya redactado, cabe entero, su final podría
 * ser un token partido: se registra únicamente la marca.
 */
export function redactText(text: string): string {
  const out = redactJwts(
    redactUserinfo(
      redactKeyValues(
        text
          .slice(0, MAX_SCANNED_LENGTH)
          .replace(BEARER, `$1${REDACTED}`)
          .replace(BASIC, redactBasic)
          .replace(SVIX_SIGNATURE, REDACTED),
      ),
    ),
  );
  const skipped = Math.max(text.length - MAX_SCANNED_LENGTH, 0);
  if (skipped > 0 && out.length <= MAX_STRING_LENGTH) {
    return `[truncado: ${text.length} caracteres]`;
  }
  const extra = out.length + skipped - MAX_STRING_LENGTH;
  return extra > 0
    ? `${out.slice(0, MAX_STRING_LENGTH)}…[truncado: ${extra} caracteres]`
    : out;
}
