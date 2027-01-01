import { MAX_STRING_LENGTH, REDACTED, redactText } from './redact-text';

const HEADER = 'eyJhbGciOiJIUzI1NiJ9';
const JWT = `${HEADER}.eyJzdWIiOiJzaW50In0.c2ludGV0aWNv-_x`;
const SIG = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';

describe('redactText', () => {
  it.each([
    [
      'Bearer',
      '401 con Bearer abc.DEF-1_~+/= fin',
      `401 con Bearer ${REDACTED} fin`,
    ],
    ['Bearer corto', 'Bearer abc', `Bearer ${REDACTED}`],
    [
      'sin mayúsculas',
      'authorization: bearer abc, x',
      `authorization: bearer ${REDACTED}, x`,
    ],
    ['salto de línea', 'Bearer\n abc', `Bearer\n ${REDACTED}`],
    ['codificado', 'h=Bearer%20abc%2Fd&x', `h=Bearer%20${REDACTED}`],
    ['token con |', 'Bearer 1|abc', `Bearer ${REDACTED}`],
    ['entre comillas', 'Bearer "abc" x', `Bearer "${REDACTED}" x`],
    [
      'dentro de JSON',
      '{"h":"Bearer abc","b":1}',
      `{"h":"Bearer ${REDACTED}","b":1}`,
    ],
    [
      'varios Bearer',
      'Bearer a1 y Bearer b2',
      `Bearer ${REDACTED} y Bearer ${REDACTED}`,
    ],
    ['JWT', `jwt ${JWT} rechazado`, `jwt ${REDACTED} rechazado`],
    ['JWT y punto final', `Rechazado: ${JWT}.`, `Rechazado: ${REDACTED}.`],
    ['JWT en URL', `/x?t=${JWT}&p=2`, `/x?t=${REDACTED}&p=2`],
    ['JWT codificado', `t%3D${JWT}`, `t%3D${REDACTED}`],
    ['JWT tras _', `id_${JWT}`, `id_${REDACTED}`],
    ['JWT tras puntos', `a.b.${JWT}`, `a.b.${REDACTED}`],
    ['cabecera no habitual', 'eyJab.cd.ef', REDACTED],
    ['JWT sin firma', `${HEADER}.eyJzdWIiOjF9.`, `${REDACTED}.`],
    ['JWE', `${HEADER}..aXY.Y2lwaGVy.dGFn x`, `${REDACTED} x`],
    ['dos JWT', `${JWT} ${JWT}`, `${REDACTED} ${REDACTED}`],
    ['firma Svix', `firma ${SIG} mala`, `firma ${REDACTED} mala`],
    ['varias firmas', `${SIG} ${SIG}`, `${REDACTED} ${REDACTED}`],
    ['firma corta con relleno', 'v1,YWJj= x', `${REDACTED} x`],
    ['firma larga sin relleno', 'v1,abcdefghijklmnop', REDACTED],
    ['firma asimétrica', 'v1a,abcdefghijklmnop', REDACTED],
    ['firma codificada', 'v1%2Cabcdefghijklmnop', REDACTED],
    [
      'cabecera svix',
      'svix-id: msg_1, svix-timestamp=17',
      `svix-id: ${REDACTED}, svix-timestamp=${REDACTED}`,
    ],
    [
      'cabecera svix en JSON',
      '{"svix-id":"msg_1"}',
      `{"svix-id":"${REDACTED}"}`,
    ],
    [
      'svix en JSON escapado',
      '{\\"svix-id\\":\\"msg_1\\"}',
      `{\\"svix-id\\":\\"${REDACTED}\\"}`,
    ],
    [
      'cabecera y firma',
      `svix-signature: ${SIG} ${SIG}`,
      `svix-signature: ${REDACTED} ${REDACTED}`,
    ],
  ])('redacta solo el fragmento: %s', (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  it('redacta el valor que sigue a «bearer token»', () => {
    expect(redactText('bearer token: abc1 x')).toBe(
      `bearer token: ${REDACTED} x`,
    );
  });

  it.each([
    'mensaje normal, sin credenciales.',
    'at SurveyJob.run (/app/surveyJob.run.js:1:2)',
    'moneyJournal.find.one',
    'eyJabc sin puntos. Fin',
    'versiones v1,v2,v3',
    'env1,abcdefghijklmnopqrst',
    'falta la cabecera svix-id',
    'forbearer abc',
    '0b9c6a52-9f5e-4c39-9d0e-1c1f6a1b2c3d',
    'role.permissions.update',
  ])('no toca %p', (text) => {
    expect(redactText(text)).toBe(text);
  });

  it('recorta después de redactar: un token en el corte no queda a medias', () => {
    const pad = 'x '.repeat(MAX_STRING_LENGTH / 2 - 5);
    const out = redactText(`${pad}${JWT} ${'y'.repeat(50)}`);
    expect(out).not.toContain('eyJ');
    expect(out.startsWith(`${pad}${REDACTED}`)).toBe(true);
    expect(out).toMatch(/…\[truncado: 51 caracteres\]$/);
  });

  it('no recorta en el límite exacto', () => {
    const text = 'a'.repeat(MAX_STRING_LENGTH);
    expect(redactText(text)).toBe(text);
  });

  // 1 MiB por caso: con retroceso cuadrático serían minutos.
  const MIB = 1_048_576;
  const fill = (unit: string) =>
    unit.repeat(Math.ceil(MIB / unit.length)).slice(0, MIB);
  it.each([
    ['eyJ repetido', fill('eyJ')],
    ['eyJ tras guion', fill('-eyJ')],
    ['cabeceras JWT sin punto', fill('eyJhbGci')],
    ['eyJ y punto final', `${fill('-eyJ')}.`],
    ['segmentos eyJ.', fill('eyJ.')],
    ['puntos', `eyJ${fill('.')}`],
    ['bearer repetido', fill('bearer ')],
    ['bearer y espacios', `bearer${fill(' ')}`],
    ['bearer token y separadores', `bearer token${fill(' ')}`],
    ['bearer token repetido', fill('bearer token ')],
    ['bearer%20', fill('bearer%20')],
    ['v1, repetido', fill('v1,')],
    ['v1, sin relleno', fill('v1,abcdefghijklmno ')],
    ['v1, largo', `v1,${fill('a')}!`],
    ['svix- repetido', fill('svix-')],
    ['svix-id y espacios', `svix-id${fill(' ')}`],
    ['svix-id repetido', fill('svix-id ')],
    ['una sola letra', fill('a')],
  ])('1 MiB adversarial en menos de 100 ms: %s', (_name, text) => {
    // El mejor de tres: mide el algoritmo, no una pausa puntual de la máquina.
    const times = [0, 1, 2].map(() => {
      const start = performance.now();
      redactText(text);
      return performance.now() - start;
    });
    expect(Math.min(...times)).toBeLessThan(100);
  });
});
