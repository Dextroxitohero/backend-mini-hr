// Código `%XX`, también codificado dos o tres veces (`%2520`).
export const pct = (codes: string) => `%(?:25){0,2}(?:${codes})`;

/** `ñ` o `Ñ` codificada en URL o escapada en JSON, para componer expresiones. */
export const ENCODED_ENYE = `${pct('C3')}${pct('B1|91')}|n(?:${pct('CC')}${pct('83')}|\\\\+u0303)|${pct('F1|D1')}|\\\\+u00[fd]1`;
const ENCODED_ENYE_PATTERN = new RegExp(ENCODED_ENYE, 'gi');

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

/**
 * `userRFC_code` → `user`, `RFC`, `code`. Una sigla seguida de otra palabra da
 * además sus partes: `SMSOTPCode` → `SMSOTPCode`, `SMSOTP`, `Code`. Se conserva
 * la entera porque en `OTPcode` el corte caería en `OT` + `Pcode`.
 */
export function wordsOf(key: string): string[] {
  return key
    .split(/(?<=[a-z0-9])(?=[A-Z])|[^A-Za-z0-9]+/)
    .flatMap((word) => [word, ...word.split(/(?<=[A-Z])(?=[A-Z][a-z])/)]);
}

/** Si el valor de una clave con este nombre no se debe registrar. */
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
