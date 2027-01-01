/** Marcador que reemplaza valores sensibles en logs. */
export const REDACTED = '[REDACTED]';

/** Máximo de caracteres de cada texto registrado (sin contar la marca). */
export const MAX_STRING_LENGTH = 8_192;

// Sin ReDoS: cada expresión empieza en un literal que no cabe dentro de lo que
// ella misma consume, así que ningún tramo del texto se recorre dos veces.

// `Bearer <token>`, también `Bearer%20x` y `bearer token: x`. Ante la duda se
// redacta: `bearer ausente` pierde una palabra, pero ningún token se escapa.
const BEARER =
  /(?<![a-z0-9])(bearer(?:\s|%20)+(?:tokens?[\s:=]+)?["']?)[^\s"',;<>(){}[\]\\]+/gi;

// Firma de Svix `v1,<base64>`: larga o con relleno `=`, para no tocar `v1,v2`.
const SVIX_SIGNATURE =
  /(?<![a-z0-9])v1a?(?:,|%2C)(?:[\w+/-]{16,}={0,2}|[\w+/-]+={1,2})/gi;

// Cabecera de Svix escrita en un texto: `svix-id: msg_x`, `"svix-id":"msg_x"`.
const SVIX_HEADER = /(svix-[a-z]+\\?["']?\s*[:=]\s*\\?["']?)[^\s"',;\\]+/gi;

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

/**
 * Sustituye en un texto libre los fragmentos con forma de credencial y lo
 * recorta a `MAX_STRING_LENGTH`. Se recorta después de redactar: al revés, un
 * token partido por el corte dejaría de reconocerse.
 */
export function redactText(text: string): string {
  const out = redactJwts(
    text
      .replace(BEARER, `$1${REDACTED}`)
      .replace(SVIX_SIGNATURE, REDACTED)
      .replace(SVIX_HEADER, `$1${REDACTED}`),
  );
  const extra = out.length - MAX_STRING_LENGTH;
  return extra > 0
    ? `${out.slice(0, MAX_STRING_LENGTH)}…[truncado: ${extra} caracteres]`
    : out;
}
