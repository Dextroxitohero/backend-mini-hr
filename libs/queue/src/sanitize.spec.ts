import {
  MAX_FAILED_REASON_LENGTH,
  REDACTED,
  redactSecrets,
  sanitizeError,
} from './sanitize';

// Todos los valores son sintéticos: ningún host, usuario ni clave real.
const SECRET = 'clave-sintetica-123';

describe('redactSecrets', () => {
  it.each([
    [
      'URL Redis con usuario y clave',
      `connect ECONNREFUSED redis://usuario-sint:${SECRET}@redis.example.test:6379`,
      `connect ECONNREFUSED redis://${REDACTED}@redis.example.test:6379`,
    ],
    [
      'URL SMTP con TLS',
      `Invalid login smtps://buzon-sint:${SECRET}@smtp.example.test:465/`,
      `Invalid login smtps://${REDACTED}@smtp.example.test:465/`,
    ],
    [
      'URL PostgreSQL sin clave (solo usuario)',
      'fallo postgresql://usuario-sint@db.example.test/app',
      `fallo postgresql://${REDACTED}@db.example.test/app`,
    ],
    [
      'clave=valor y variables de entorno',
      `password=${SECRET} REDIS_PASSWORD: ${SECRET}`,
      `password=${REDACTED} REDIS_PASSWORD: ${REDACTED}`,
    ],
    [
      'JSON con comillas',
      `{"token":"${SECRET}","api_key":"${SECRET}"}`,
      `{"token":"${REDACTED}","api_key":"${REDACTED}"}`,
    ],
    [
      'query string',
      `GET https://api.example.test/x?access_key=${SECRET}&page=2`,
      `GET https://api.example.test/x?access_key=${REDACTED}&page=2`,
    ],
    [
      'cabecera Authorization con Bearer',
      `Authorization: Bearer ${SECRET}`,
      `Authorization: ${REDACTED}`,
    ],
    ['Bearer suelto', `401 con Bearer ${SECRET}`, `401 con Bearer ${REDACTED}`],
    [
      'JWT suelto',
      'jwt eyJhbGciOiJzaW50In0.eyJzdWIiOiJzaW50In0.c2ludGV0aWNh rechazado',
      `jwt ${REDACTED} rechazado`,
    ],
  ])('%s', (_caso, input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it('no altera mensajes sin credenciales', () => {
    const msg = 'SMTP no disponible: timeout tras 3000 ms en smtp.example.test';
    expect(redactSecrets(msg)).toBe(msg);
  });
});

describe('sanitizeError', () => {
  it('redacta antes de truncar y no incluye stack', () => {
    const err = new Error(
      `${'x'.repeat(480)} redis://usuario-sint:${SECRET}@redis.example.test:6379`,
    );
    const { failedReason } = sanitizeError(err);
    expect(failedReason).toHaveLength(MAX_FAILED_REASON_LENGTH + 1);
    expect(failedReason).not.toContain(SECRET);
    expect(failedReason).not.toContain('clave-sint');
    expect(failedReason).not.toContain(' at ');
  });

  it('acepta valores que no son Error', () => {
    expect(sanitizeError(`token=${SECRET}`)).toEqual({
      errorName: 'Error',
      failedReason: `token=${REDACTED}`,
    });
  });

  it('acota mensajes enormes antes de examinar', () => {
    const { failedReason } = sanitizeError(new Error('a'.repeat(100_000)));
    expect(failedReason).toHaveLength(MAX_FAILED_REASON_LENGTH + 1);
  });

  it('nombre de error no identificable → "Error" (sin inyección)', () => {
    const err = new Error('x');
    err.name = `Nombre\n{"level":"info"} ${SECRET}`;
    expect(sanitizeError(err).errorName).toBe('Error');
    const typed = new TypeError('t');
    expect(sanitizeError(typed).errorName).toBe('TypeError');
  });

  it('message no textual → cadena vacía', () => {
    const err = new Error('x');
    (err as unknown as { message: unknown }).message = { secreto: SECRET };
    expect(sanitizeError(err).failedReason).toBe('');
  });
});
