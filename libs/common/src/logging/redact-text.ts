import { ENCODED_ENYE, isSensitiveKey, pct } from './sensitive-key';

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

// Principio de palabra. El `0` de `%20` o la `n` de un `\n` escrito con barra no
// forman parte de la palabra que sigue.
const START = `(?:(?<![a-z0-9])|(?<=${pct('[0-9a-f]{2}')}|\\\\[nrt]|\\\\u[0-9a-f]{4}))`;
// La condición va detrás del literal: así el motor busca primero el literal.
const word = (literal: string) => `${literal}(?<=${START}${literal})`;

// Entre el esquema y la credencial: espacios, `+`, `:`, `=`, comillas (también
// escapadas), lo que abre un paréntesis (`Bearer [x]`) y sus formas `%XX`.
const SCHEME_SEPARATOR = `(?:[\\s:=+"'\\\\[({<]|${pct('20|09|0A|0D|22|27|2B|3A|3D')})+`;

// `Bearer <token>`, también `Bearer%20x`, `Bearer: x`, `Bearer \"x\"` y
// `bearer token: x`. Ante la duda se redacta: `bearer ausente` pierde una
// palabra, pero ningún token se escapa. Lo ya redactado no se repite.
const BEARER = new RegExp(
  `(${word('bearer')}${SCHEME_SEPARATOR}(?:tokens?${SCHEME_SEPARATOR})?)(?!REDACTED\\])[^\\s"',;<>(){}[\\]\\\\]+`,
  'gi',
);

// `Bearer%5Bx%5D`. Va después de las claves: en `Bearer%5Btoken: x`, al revés, se
// llevaría `token:` y dejaría `x` a la vista.
const BEARER_ENCODED = new RegExp(
  `(${word('bearer')}${pct('28|3C|5B|7B')}(?:${pct('22|27')})?)(?!\\[REDACTED\\])[^\\s"',;<>(){}[\\]\\\\]+`,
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
// una posición del stack. `authorization` va aparte: su valor lleva un esquema, y
// `AuthorizationGuard: x` es el nombre de una clase; `cookie`, también, porque su
// valor lleva varios pares. `nip` y `pin` sin comillas solo cuentan en la forma de
// `util.inspect`, `{ pin: '1' }`: en una frase, `pin: x` es texto corriente.
const KEY_QUOTE = `(?:\\\\*["']|${pct('22|27')})`;
const BLANKS = '(?:[^\\S\\n]|%20)*';
// Espacios y saltos de línea, también escritos con barra.
const GAP = '(?:\\s|\\\\[nrt])*';
const ASSIGN = `(?:[:=]>?|${pct('3A|3D')})`;
const KEY = new RegExp(
  // `added`: las que no siempre se reconocieron (ver `Field.skips`). En `pin`, la
  // condición va detrás: delante, recorrería los espacios en cada uno.
  `(?:(?<added>authorization(?:[-_]|${pct('2D|5F')})?code|x-amz-signature|` +
    `(?:nip|pin)(?<=[{,]${GAP}(?:nip|pin))(?=:${BLANKS}(?:\\\\*["'\`]|-?\\d)))|` +
    `(?<auth>authorization)(?=(?:[-_]?header)?(?![\\w-]))|(?<cookie>cookies?)(?=(?:[-_]?header)?(?![\\w-]))|` +
    `pass(?:word|wd|phrase|code)|pwd|contrase(?:ñ|ni|n\u0303?|${ENCODED_ENYE})a|secret|token|credential|` +
    `(?:api|access|private|signing|encryption)(?:[-_. +]|${pct('20|2D|2E|5F')})?key|svix(?:[-_]|${pct('2D|5F')})[a-z])[\\w-]*`,
  'gi',
);
// Cualquier clave entre comillas con un valor JSON detrás (`falta el "pin": revisa`
// es una frase). Si es sensible lo decide `isSensitiveKey`, como en un objeto.
const QUOTED_KEY = new RegExp(
  `(?<=["']|${pct('22|27')})((?:(?!${pct('22|27')})[^"'\\\\\\n]){1,100})` +
    `${KEY_QUOTE}${BLANKS}${ASSIGN}${BLANKS}(?=${KEY_QUOTE}|[\\d{[-])`,
  'gi',
);
// Resto de una clave compuesta: `password.value`, `password[a][b]`,
// `user[password]`, `token%5Fhash`.
const KEY_PATH = new RegExp(
  `(?:\\[["']?[\\w-]*["']?\\]|\\]|${pct('5B')}[\\w-]*${pct('5D')}|${pct('5D')}|(?:\\.|${pct('2D|2E|5F')})[\\w-]+)+`,
  'iy',
);
// Entre clave y valor: `=`, `: `, `":`, `\":`, `=>`, `%3D`.
const KEY_SEPARATOR = new RegExp(
  `${KEY_QUOTE}?${BLANKS}${ASSIGN}${BLANKS}`,
  'iy',
);
const COLON = new RegExp(`:|${pct('3A')}`, 'i');
// Una clave compuesta sin comillas solo cuenta con `=`: `[TokenService]: x` y
// `token.js:12` no son claves.
const PATH_SEPARATOR = new RegExp(
  `(?=${KEY_QUOTE}|${BLANKS}(?:=|${pct('3D')}))${KEY_SEPARATOR.source}`,
  'iy',
);
// Valor sin comillas: hasta un espacio, comilla, `&`, `,` o `;`.
const BARE = `[^\\s"'&,;]`;
const BARE_VALUE = new RegExp(`${BARE}*`, 'y');
// Entre comillas; sin cerrar, hasta el final de la línea y no menos.
const QUOTED = `\\\\*(?:"[^"\\n]*(?:"|(?![^\\n]))|'[^'\\n]*(?:'|(?![^\\n])))`;

// `Authorization: <valor>` o `<esquema> <valor>`. Con parámetros (`Digest a="x",
// b="y"`, `AWS4-HMAC-SHA256 Credential=x, SignedHeaders=a;b, Signature=y`), todos
// ellos, también con los espacios codificados. Un `;` es parte del valor salvo que
// detrás empiece otro parámetro.
const AUTH_SPACE = `(?:[ \\t+]|${pct('20|09')})`;
const AUTH_NAME = `[\\w-]+(?:=|${pct('3D')})`;
const AUTH_PARAM = `${AUTH_NAME}(?:${QUOTED}|${BARE}*(?:;(?!${AUTH_NAME})${BARE}+)*)`;
const AUTH_MORE = `(?:${AUTH_SPACE}*[,;]${AUTH_SPACE}*${AUTH_PARAM})`;
const AUTH_VALUE = new RegExp(
  // Con el espacio codificado, solo si es una lista: lo demás cabe en `BARE`. En
  // `abc+def=` no hay parámetros: es un base64.
  `[\\w-]+${AUTH_SPACE}+(?!${AUTH_NAME}(?:[\\s,;&]|$))${AUTH_PARAM}${AUTH_MORE}+|` +
    `${BARE}+(?:[ \\t]+(?:${AUTH_PARAM}${AUTH_MORE}*|${QUOTED}|${BARE}+))?`,
  'iy',
);
// Firma fuera de `Authorization`: `X-Amz-Signature=x` o la cabecera AWS4 suelta.
const SIGNATURE = new RegExp(
  `(signature(?:=|${pct('3D')})\\\\*["']?)(?!\\[REDACTED\\])[^\\s"'&,;<>\\\\]+`,
  'gi',
);

// `Cookie: a=x; b=y` y `Set-Cookie: a=x; Expires=Wed, 01 Jan 2027 ...; Secure, b=y`:
// todos los pares. Tras una coma solo sigue otro par (`Cookie: x, falta y`), y tras
// un `;`, cualquier cosa menos otra cabecera (`; host: h`).
const cookiePairs = (char: string) => {
  const name = `(?:(?!=)${char})+`;
  const date = `[a-z]{3,9}, \\d{1,2}[ -][a-z]{3}[ -]\\d{2,4} [\\d:]{8} GMT`;
  const value = `=(?:${date}|${QUOTED}|(?:${char}|,(?!${name}=)(?=${char}))*)`;
  const pair = `(?:${name}(?:${value})?|${value})`;
  const semicolon = `;[; \\t]*(?![\\w-]+:(?:\\s|$))`;
  return {
    value: new RegExp(
      `${pair}(?:[ \\t]*(?:${semicolon}${pair}|,[ \\t]*${name}${value}))*`,
      'iy',
    ),
    /** Lo que separa un valor del par siguiente. */
    separator: new RegExp(
      `[ \\t]*(?:${semicolon}(?=${char})|,[ \\t]*(?=${name}=))`,
      'iy',
    ),
  };
};
// En una cabecera `&` es parte del valor; en `?cookie=x&p=2`, no.
const COOKIE_HEADER = cookiePairs(`[^\\s"',;]`);
const COOKIE_PARAM = cookiePairs(BARE);
type CookiePairs = typeof COOKIE_HEADER;

// Nombre de cabecera con credencial, en un arreglo `[nombre, valor, ...]`. La
// palabra se busca en una condición, que no retrocede en `x-tokentokentoken...`.
const HEADER_NAME = `(?:(?:proxy-)?authorization|(?:set-)?cookie|svix-[\\w-]+|x-(?=[\\w-]*(?:token|key|secret|signature|session))[\\w-]+)`;
/** Un texto que es, entero, el nombre de una cabecera con credencial. */
export const CREDENTIAL_HEADER = new RegExp(`^${HEADER_NAME}$`, 'i');
// `'authorization', 'x'`: la coma entre comillas distingue el par de una frase.
const HEADER_PAIR = new RegExp(
  `(?<=["']|${pct('22|27')})${HEADER_NAME}${KEY_QUOTE}${GAP}(?:,|${pct('2C')})${GAP}(?=${KEY_QUOTE})`,
  'gi',
);

// Lo que `util.inspect` antepone a un objeto o arreglo: `<ref *1>`, `Foo`,
// `Map(1)`, `Foo [Tag]`, `[Object: null prototype]`, `Foo <Bar prototype>`. Un
// arreglo solo lleva nombre con su tamaño: en `x [TokenService]` no hay prefijo.
const CLASS_NAME = `[\\w$\u00c0-\u024f]{1,100}`;
const INSPECT_TAG = `\\[[^[\\]{}"'\\n]{1,100}\\] `;
const INSPECT_PREFIX = new RegExp(
  `(?:<ref \\*\\d+> )?(?:` +
    `(?:${CLASS_NAME}(?:\\(\\d+\\))? )?(?:${INSPECT_TAG})?(?:<[^<>\\n]{1,100}> )?(?=\\{)|` +
    `(?:${CLASS_NAME}\\(\\d+\\) (?:${INSPECT_TAG})?|\\[(?:Arguments|[^[\\]{}"'\\n]{1,100}: null prototype)\\] )?(?=\\[))`,
  'y',
);
const INSPECT_BUFFER = /<(?:Slow)?Buffer[^<>\n]*>/y;
// `util.inspect` parte un texto de varias líneas: `'a\n' +\n  'b'`.
const INSPECT_CONCAT = /[ \t]*\+[ \t]*\r?\n[ \t]*(?=["'`])/y;

// `Bearer` y `Basic` ya redactados: se conserva el nombre del esquema.
const AUTH_DONE = new RegExp(
  `(?:bearer|basic)${SCHEME_SEPARATOR}(?:tokens?${SCHEME_SEPARATOR})?\\[REDACTED\\]`,
  'iy',
);

// `util.inspect` usa acentos graves si el texto lleva `'` y `"`. En «`token:` x» el
// acento cierra una cita.
const QUOTE = /\\*(?:["']|`(?=\S))/y;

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

/**
 * Final del texto entre comillas que empieza en `start` (o el del texto, si no se
 * cierra). Las comillas pueden ir escapadas (`\"x\"`): las cierra una con las
 * mismas barras, sin contar las parejas que son barras del contenido.
 */
function stringEnd(text: string, start: number): number {
  let open = start;
  while (text[open] === '\\') open += 1;
  const escapes = open - start;
  let from = open + 1;
  for (;;) {
    const at = text.indexOf(text[open], from);
    if (at === -1) return text.length;
    let first = at;
    while (first > from && text[first - 1] === '\\') first -= 1;
    if ((at - first) % (2 * (escapes + 1)) === escapes) return at + 1;
    from = at + 1;
  }
}

/**
 * Final del objeto o arreglo que empieza en `start` (o el del texto, si no se
 * cierra). Cuenta niveles y salta los textos entre comillas; recorre cada
 * carácter una vez.
 */
function nestedEnd(text: string, start: number): number {
  let depth = 0;
  let escapes = 0;
  let at = start;
  while (at < text.length) {
    const char = text[at];
    if (char === '\\') {
      escapes += 1;
      at += 1;
      continue;
    }
    // El apóstrofo de `it's` no abre un texto.
    const opens =
      char === '"' ||
      ((char === "'" || char === '`') &&
        !/\w/.test(text.charAt(at - escapes - 1)));
    if (opens) {
      at = stringEnd(text, at - escapes);
    } else {
      at += 1;
      if (char === '{' || char === '[') depth += 1;
      if (char === '}' || char === ']') depth -= 1;
      if (depth === 0) return at;
    }
    escapes = 0;
  }
  return text.length;
}

/** Final de lo que `pattern` (con `y`) reconoce en `start`; `start` si nada. */
function matchEnd(pattern: RegExp, text: string, start: number): number {
  pattern.lastIndex = start;
  return pattern.test(text) ? pattern.lastIndex : start;
}

/** Final de un texto entre comillas y de los que `util.inspect` le une con `+`. */
function quotedEnd(text: string, start: number): number {
  let end = stringEnd(text, start);
  for (;;) {
    const next = matchEnd(INSPECT_CONCAT, text, end);
    if (next === end) return end;
    end = stringEnd(text, next);
  }
}

/** Copia de `text` con cada tramo `[start, end)` redactado entre sus comillas. */
class Redaction {
  private out = '';
  private copied = 0;

  constructor(private readonly text: string) {}

  /** `start` no decrece. Lo que ya cubre el tramo anterior no se repite. */
  add(start: number, end: number): void {
    const from = Math.max(start, this.copied);
    if (end <= from) return;
    // Un tramo contiguo al anterior se une a su marca.
    if (from > this.copied || this.out === '') {
      const quoteEnd = matchEnd(QUOTE, this.text, start);
      const quote = from === start ? this.text.slice(start, quoteEnd) : '';
      this.out += this.text.slice(this.copied, from) + quote + REDACTED + quote;
    }
    this.copied = end;
  }

  toString(): string {
    return this.out + this.text.slice(this.copied);
  }
}

/** Una clave sensible con valor. */
interface Field {
  readonly at: number;
  /** Inicio del valor. */
  readonly start: number;
  /** Separada con `=`, como un par de una cookie, y no con `:`. */
  readonly assigned: boolean;
  /** Patrón de un valor con espacios. */
  readonly special?: RegExp;
  readonly cookie?: CookiePairs;
  /**
   * Si se puede saltar un valor entre comillas o con niveles. En una clave poco
   * segura (`cookie`, `pin`, codificada, compuesta) se miran también las de dentro:
   * en `cookie: "token":x`, las comillas no son las de la cookie.
   */
  readonly skips: boolean;
  /** Clave que no siempre se reconoció: no debe romper una URL. */
  readonly added: boolean;
}

/**
 * Caracteres que se pueden recorrer otra vez por valores dentro de otros. Un log
 * real se queda muy lejos; sin límite, `authorization=a%20b=c,` repetido sería
 * cuadrático.
 */
const MAX_OVERLAP = 1_048_576;

/** Busca las claves de `KEY` con valor en un texto, y dónde acaba cada valor. */
class FieldScanner {
  // Final de la última ruta sin valor detrás. En `token.token.token` todas las
  // claves acaban en la misma: se recorre una vez y no una por clave.
  private deadEnd = 0;
  // Último tramo `BARE`: en `token=token=token=` todos los valores acaban en él.
  private bareStart = 0;
  private bareEnd = -1;
  private scanned = 0;
  private overlap = 0;

  // `usuario:clave@` de cada URL: inicio y posición de la última `@`.
  private readonly hosts: readonly (readonly [number, number])[];

  constructor(private readonly text: string) {
    const ends = new Map<number, number>();
    for (const pattern of text.includes('://') ? USERINFO : []) {
      for (const { index, 0: found } of text.matchAll(pattern)) {
        const end = index + found.length - 1;
        ends.set(index, Math.max(end, ends.get(index) ?? 0));
      }
    }
    this.hosts = [...ends].sort((a, b) => a[0] - b[0]);
  }

  /** La primera clave con separador a partir de `from`. */
  next(from: number): Field | undefined {
    const { text } = this;
    KEY.lastIndex = from;
    // `exec` y no `replace`: la mayoría de las claves no llevan valor detrás.
    for (let key = KEY.exec(text); key !== null; key = KEY.exec(text)) {
      const keyEnd = KEY.lastIndex;
      if (keyEnd < this.deadEnd) continue;
      const pathEnd = matchEnd(KEY_PATH, text, keyEnd);
      const pattern = pathEnd > keyEnd ? PATH_SEPARATOR : KEY_SEPARATOR;
      const start = matchEnd(pattern, text, pathEnd);
      if (start === pathEnd) {
        this.deadEnd = pathEnd;
        continue;
      }
      const { added, auth, cookie: isCookie } = key.groups ?? {};
      if (auth && matchEnd(AUTH_DONE, text, start) > start) continue;
      const separator = text.slice(pathEnd, start);
      const cookie = !isCookie
        ? undefined
        : separator.includes(':')
          ? COOKIE_HEADER
          : COOKIE_PARAM;
      return {
        at: key.index,
        start,
        assigned: !COLON.test(separator),
        special: auth ? AUTH_VALUE : cookie?.value,
        cookie,
        added: Boolean(added ?? isCookie),
        skips:
          !(added ?? isCookie) && pathEnd === keyEnd && !/[%\\]/.test(key[0]),
      };
    }
    return undefined;
  }

  /**
   * Final del valor que empieza en `start` (`start` si no hay), y hasta dónde llega
   * su parte entre comillas o con niveles. `special` es el patrón de un valor con
   * espacios (`Authorization`, `Cookie`).
   */
  range(start: number, special?: RegExp): [closed: number, end: number] {
    const { text } = this;
    // Agotado el presupuesto, todo lo que queda se da por secreto.
    if (this.overlap > MAX_OVERLAP) return [text.length, text.length];
    const [closed, end, walked] = this.measure(start, special);
    if (start < this.scanned) this.overlap += walked - start;
    this.scanned = Math.max(this.scanned, walked);
    return [closed, end];
  }

  /**
   * Final de un valor, ajustado para no partir el `usuario:clave@` de una URL, que
   * dejaría de reconocerse. Si una clave `added` está dentro (`redis://u:Xcookie=y@h`), acaba
   * antes de la `@`; si solo llega a su principio (`cookie=redis://u:&X@h`), la cubre.
   */
  keepHost(added: boolean, at: number, start: number, end: number): number {
    const own = added ? this.hostAt(at) : undefined;
    if (own !== undefined) return Math.max(start, Math.min(end, own));
    return this.hostAt(end) ?? end;
  }

  /** La `@` de la URL cuyo `usuario:clave` contiene la posición `at`. */
  private hostAt(at: number): number | undefined {
    let low = 0;
    let high = this.hosts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.hosts[middle][0] < at) low = middle + 1;
      else high = middle;
    }
    const end = this.hosts[low - 1]?.[1];
    return end !== undefined && at < end ? end : undefined;
  }

  /** Como `range`, y hasta dónde se recorrió sin contar `bareRun`, que se recuerda. */
  private measure(
    start: number,
    special?: RegExp,
  ): [closed: number, end: number, walked: number] {
    const { text } = this;
    const quote = matchEnd(QUOTE, text, start);
    if (quote > start) {
      const end = quotedEnd(text, start);
      // Un acento grave también puede ser un carácter del secreto.
      if (text[quote - 1] === '`') {
        const plain = special ? matchEnd(special, text, start) : start;
        return [
          start,
          Math.max(plain, this.bareRun(end)),
          Math.max(plain, end),
        ];
      }
      return [stringEnd(text, start), end, end];
    }
    const buffer = matchEnd(INSPECT_BUFFER, text, start);
    if (buffer > start) return [start, this.bareRun(buffer), buffer];
    const open = matchEnd(INSPECT_PREFIX, text, start);
    if (text[open] === '{' || text[open] === '[') {
      const close = nestedEnd(text, open);
      return [open === start ? close : start, this.bareRun(close), close];
    }
    if (!special) return [start, this.bareRun(start), start];
    const end = matchEnd(special, text, start);
    return [start, end, end];
  }

  private bareRun(from: number): number {
    if (from < this.bareStart || from > this.bareEnd) {
      this.bareStart = from;
      this.bareEnd = matchEnd(BARE_VALUE, this.text, from);
    }
    return this.bareEnd;
  }
}

/**
 * Dónde cortar una cookie que empieza en `start` y sigue con la clave de `at`. Tras
 * `;` o `,`, antes de la separación, para conservar el nombre (`; x-api-key`). Si no,
 * no se corta: la clave puede ser parte del secreto (`cookie: Xtoken: y`).
 */
function cookieCut(
  text: string,
  start: number,
  at: number,
): number | undefined {
  let word = at;
  while (word > start && /[\w-]/.test(text[word - 1])) word -= 1;
  let stop = word;
  while (stop > start && /[;,\s]/.test(text[stop - 1])) stop -= 1;
  return /[;,]/.test(text.slice(stop, word)) ? stop : undefined;
}

/** Un tramo por redactar; puede crecer si una clave de dentro llega más allá. */
interface Region {
  readonly start: number;
  readonly end: number;
  readonly cookie?: CookiePairs;
  /** Cookie que sigue tras este tramo: `cookie: a=1; token=x; b=2`. */
  readonly resume?: CookiePairs;
}

/**
 * `password=x`, `"token":"x"`, `\"secret\":\"x y\"`, `svix-id: msg_x`. Redacta la unión
 * de los valores de todas las claves, también de las que están dentro de otro valor:
 * en `password=MiSecret1: no vale`, tanto `MiSecret1:` como `no`. Un tramo nunca encoge
 * por lo que lleve dentro, salvo una cookie ante `; clave` (ver `cookieCut`).
 */
function redactKeyValues(text: string): string {
  const redaction = new Redaction(text);
  const scanner = new FieldScanner(text);
  let region: Region = { start: 0, end: 0 };
  // Hasta dónde llegan los valores que no son de una cookie: ahí no se corta.
  let covered = 0;
  let field = scanner.next(0);
  while (field !== undefined) {
    const { at, start, cookie, assigned, special, skips, added } = field;
    const [closed, full] = scanner.range(start, special);
    const inside = at < region.end;
    const end =
      added || inside ? scanner.keepHost(added, at, start, full) : full;
    if (!inside) {
      redaction.add(region.start, region.end);
      region = { start, end, cookie };
    } else if (end > region.end) {
      const from = Math.max(region.start, covered);
      const stop = cookieCut(text, from, at);
      redaction.add(region.start, stop ?? region.end);
      const resume = assigned ? (region.cookie ?? region.resume) : undefined;
      region = { start, end, cookie, resume };
    }
    if (!cookie) covered = Math.max(covered, end);
    field = scanner.next(skips && !inside ? closed : start);
    const { resume } = region;
    if (resume && !(field && field.at < region.end)) {
      const pair = matchEnd(resume.separator, text, region.end);
      if (pair > region.end) {
        field = {
          at: pair,
          start: pair,
          assigned: true,
          special: resume.value,
          cookie: resume,
          skips: false,
          added: true,
        };
      }
    }
  }
  redaction.add(region.start, region.end);
  return redaction.toString();
}

/** `"userPin":"x"`, `\"otp\":1`: la lista de claves de los objetos. */
function redactQuotedKeys(text: string): string {
  const redaction = new Redaction(text);
  const scanner = new FieldScanner(text);
  QUOTED_KEY.lastIndex = 0;
  for (let key = QUOTED_KEY.exec(text); key; key = QUOTED_KEY.exec(text)) {
    if (!isSensitiveKey(key[1])) continue;
    const start = QUOTED_KEY.lastIndex;
    const [, end] = scanner.range(start);
    redaction.add(start, end);
    QUOTED_KEY.lastIndex = end;
  }
  return redaction.toString();
}

/** `['authorization', 'x']` (`rawHeaders`): el texto que sigue al nombre. */
function redactHeaderPairs(text: string): string {
  const redaction = new Redaction(text);
  const scanner = new FieldScanner(text);
  HEADER_PAIR.lastIndex = 0;
  while (HEADER_PAIR.test(text)) {
    const start = HEADER_PAIR.lastIndex;
    const [, end] = scanner.range(start);
    redaction.add(start, end);
    HEADER_PAIR.lastIndex = end;
  }
  return redaction.toString();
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
 * Si se examina solo el principio, su último tramo sin espacios ni comillas
 * podría ser un secreto partido (`https://u:SECR`): no se registra.
 */
export function redactText(text: string): string {
  const out = redactJwts(
    redactUserinfo(
      redactHeaderPairs(
        redactQuotedKeys(
          redactKeyValues(
            text
              .slice(0, MAX_SCANNED_LENGTH)
              .replace(BEARER, `$1${REDACTED}`)
              .replace(BASIC, redactBasic)
              .replace(SVIX_SIGNATURE, REDACTED),
          ),
        ),
      ),
    )
      .replace(SIGNATURE, `$1${REDACTED}`)
      .replace(BEARER_ENCODED, `$1${REDACTED}`),
  );
  const skipped = Math.max(text.length - MAX_SCANNED_LENGTH, 0);
  const safe = skipped > 0 ? lastRunStart(out) : out.length;
  if (safe === 0 && skipped > 0) return `[truncado: ${text.length} caracteres]`;
  const shown = Math.min(safe, MAX_STRING_LENGTH);
  const extra = out.length + skipped - shown;
  return extra > 0
    ? `${out.slice(0, shown)}…[truncado: ${extra} caracteres]`
    : out;
}

/** Inicio del último tramo sin espacios, comillas, `<` ni `>`. */
function lastRunStart(text: string): number {
  let start = text.length;
  while (start > 0 && !/[\s"'<>]/.test(text[start - 1])) start -= 1;
  return start;
}
