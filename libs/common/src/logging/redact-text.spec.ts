import {
  MAX_SCANNED_LENGTH,
  MAX_STRING_LENGTH,
  REDACTED,
  redactText,
} from './redact-text';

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
    // M-2: codificado, escapado y con otros separadores.
    ['%20Bearer%20', '/r/%20Bearer%20abc9', `/r/%20Bearer%20${REDACTED}`],
    ['%3ABearer%20', 'auth%3ABearer%20abc9', `auth%3ABearer%20${REDACTED}`],
    ['doble %', '%2520Bearer%2520abc9', `%2520Bearer%2520${REDACTED}`],
    ['tabulador %09', 'Bearer%09abc9 x', `Bearer%09${REDACTED} x`],
    ['separador +', 'Bearer+abc9 x', `Bearer+${REDACTED} x`],
    ['separador :', 'Bearer: abc9 x', `Bearer: ${REDACTED} x`],
    ['separador =', 'Bearer=abc9 x', `Bearer=${REDACTED} x`],
    ['JSON escapado', 'Bearer \\"abc9\\" x', `Bearer \\"${REDACTED}\\" x`],
    ['tras \\n escrito', 'x\\nBearer abc9', `x\\nBearer ${REDACTED}`],
    ['tras \\u0020', 'x\\u0020Bearer abc9', `x\\u0020Bearer ${REDACTED}`],
    // L-1
    ['firma con %2B', 'v1,abc%2Bdefghijklmno x', `${REDACTED} x`],
    ['firma con %2F y %3D', 'v1,abc%2Fd%3D x', `${REDACTED} x`],
    ['firma tras %20', '%20v1,abcdefghijklmnop', `%20${REDACTED}`],
    ['svix_id', 'svix_id: msg_1 x', `svix_id: ${REDACTED} x`],
    // Clave y valor en texto libre.
    ['password=', 'falló password=abc9 x', `falló password=${REDACTED} x`],
    ['pwd=', 'pwd=abc9;x', `pwd=${REDACTED};x`],
    ['secret=', 'secret=abc9', `secret=${REDACTED}`],
    ['token= en query', '/x?token=abc9&p=2', `/x?token=${REDACTED}&p=2`],
    ['con prefijo', 'REDIS_PASSWORD: abc9', `REDIS_PASSWORD: ${REDACTED}`],
    ['con sufijo', 'token_hash=abc9', `token_hash=${REDACTED}`],
    ['api.key', 'api.key=abc9', `api.key=${REDACTED}`],
    ['contraseña', 'contraseña: abc9', `contraseña: ${REDACTED}`],
    ['clave codificada', 'password%3Dabc9 x', `password%3D${REDACTED} x`],
    ['clave en JSON', '{"token":"a b","n":1}', `{"token":"${REDACTED}","n":1}`],
    [
      'clave en JSON escapado',
      '{\\"token\\":\\"a \\\\\\"b\\",\\"n\\":1}',
      `{\\"token\\":\\"${REDACTED}\\",\\"n\\":1}`,
    ],
    ['comilla sin cerrar', "secret='a b c", `secret='${REDACTED}'`],
    [
      'objeto bajo la clave',
      'secret: {"a":"x y"}, b',
      `secret: ${REDACTED}, b`,
    ],
    // Basic
    ['Basic', 'Basic dTpw x', `Basic ${REDACTED} x`],
    ['Basic con relleno', 'basic dXNlcjpwdw==', `basic ${REDACTED}`],
    ['Basic codificado', '%20Basic%20dTpw%3D', `%20Basic%20${REDACTED}`],
    ['Basic sin usuario:clave', 'Basic YWJjZGVm', `Basic ${REDACTED}`],
    ['Basic que parece una palabra', 'Basic ajph', `Basic ${REDACTED}`],
    // URL con credenciales
    [
      'URL',
      'en redis://us:abc9@h:6379/0 x',
      `en redis://${REDACTED}@h:6379/0 x`,
    ],
    ['URL sin usuario', 'redis://:abc9@h', `redis://${REDACTED}@h`],
    [
      'URL con clave que parece puerto',
      'https://u:1234@h/x',
      `https://${REDACTED}@h/x`,
    ],
    ['URL con @ en la clave', 'smtp://u:a@bc@h', `smtp://${REDACTED}@h`],
    ['URL con / y ? en la clave', 'https://u:a/b?c@h', `https://${REDACTED}@h`],
    [
      'URL con token y puerto',
      'https://abc9@h:443/x',
      `https://${REDACTED}@h:443/x`,
    ],
    [
      'URL con correo de usuario y clave',
      'https://a@b:c/x?y@h',
      `https://${REDACTED}@h`,
    ],
    [
      'clave dentro de otro valor',
      'token="a password=b c" x',
      `token="${REDACTED}" x`,
    ],
    ['URL con @ y ? en la clave', 'https://u:a@b?c@h', `https://${REDACTED}@h`],
    [
      'URL tras otra',
      'https://h:a,https://u:c@h',
      `https://h:a,https://${REDACTED}@h`,
    ],
    ['URL con clave 12/x', 'redis://u:12/x@h', `redis://${REDACTED}@h`],
    [
      'URL con solo token',
      'https://abc9@h/x?e=a@b',
      `https://${REDACTED}@h/x?e=a@b`,
    ],
    [
      'URL dentro de otra',
      'https://p/?u=https://u:c@h',
      `https://p/?u=https://${REDACTED}@h`,
    ],
    [
      'URL y clave con @ en la query',
      'redis://u:c@h?password=a@b9',
      `redis://${REDACTED}@h?password=${REDACTED}`,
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
    '%20forbearer abc',
    'usa basic auth',
    'Basic plan, basic: 5000',
    'WWW-Authenticate: Basic realm="x"',
    'Unexpected token < in JSON',
    'at next (/app/token.service.js:12:5)',
    'el token ha caducado; falta la password',
    'clave: employees.read',
    'GET https://h.test:8080/x?email=a@b.test',
    'https://h.test/react@18/index.js',
    'http://[::1]:8080/x@1',
    'http://h.test:8080/@scope/x',
    'redis://[::1]:80/x@1',
    'redis://h.test:6379?email=a@b.test',
    'https://h.test:abc avisa a a@b.test',
    'Invalid login smtp://***@h.test:587',
    'at file:///app/node_modules/@nestjs/core/x.js:1:2',
    'redis://h.test:6379 avisa a a@b.test',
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

  it('examina un tamaño acotado, sin agotar la pila con textos mayores', () => {
    const size = 16 * MAX_SCANNED_LENGTH;
    const out = redactText(`Bearer abc9 https://u:${'c'.repeat(size)}@h`);
    expect(out).toMatch(
      /^Bearer \[REDACTED\] https:\/\/u:c+…\[truncado: \d+ c/,
    );
    expect(out.length).toBeLessThan(MAX_STRING_LENGTH + 50);
    expect(redactText('a'.repeat(MAX_SCANNED_LENGTH + 5))).toContain(
      `[truncado: ${MAX_SCANNED_LENGTH + 5 - MAX_STRING_LENGTH} caracteres]`,
    );
  });

  it('un token partido por el límite de examen no queda a la vista', () => {
    const head = 'password="';
    const pad = 'x'.repeat(MAX_SCANNED_LENGTH - head.length - 15);
    const text = `${head}${pad}" https://u:abc9@h`;
    expect(redactText(text)).toBe(`[truncado: ${text.length} caracteres]`);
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
    ['%20 repetido', fill('%20')],
    ['%25 repetido', `${fill('%25')}bearer`],
    ['25 repetido', `%${fill('25')}bearer x`],
    ['bearer y separadores mezclados', `bearer${fill('%20+:="')}`],
    ['bearer token y %20', `bearer token${fill('%20')}`],
    ['bearer y barras', fill('bearer\\')],
    ['basic repetido', fill('basic ')],
    ['basic y una palabra larga', `basic ${fill('a')}`],
    ['basic y guiones', `basic ${fill('a-')}`],
    ['basic y %2B', `basic ${fill('%2B')}!`],
    ['v1, con %2B', `v1,${fill('%2B')}!`],
    ['v1, corto repetido', fill('v1,a%2F ')],
    ['token repetido', fill('token')],
    ['token- repetido', fill('token-')],
    ['token y espacios', `token${fill(' ')}`],
    ['token y espacios repetido', fill('token   ')],
    ['token y barras', fill('token\\\\')],
    ['token= repetido', fill('token=')],
    ['token=" sin cerrar', `token="${fill('\\"')}`],
    ['token=" repetido', fill('token="')],
    ['token={ repetido', fill('token={')],
    ['api- repetido', fill('api-')],
    ['svix_ repetido', fill('svix_')],
    [':// repetido', fill('://')],
    ['a:// repetido', fill('a://')],
    ['://u:c sin @', `://u:${fill('c')}`],
    ['://u:c@ repetido', fill('://u:c@')],
    [':// y muchas @', `://${fill('@')}`],
    [':// y muchos :', `://${fill(':')}@`],
    [':// y dígitos', `://u:${fill('1')}/@`],
  ])('1 MiB adversarial en menos de 100 ms: %s', (_name, text) => {
    // El mejor de varios: mide el algoritmo, no la carga de la máquina. Un coste
    // cuadrático (segundos por intento) no mejora al repetir, así que se corta.
    let best = Infinity;
    let last = 0;
    for (let i = 0; i < 15 && best >= 100 && last < 1_000; i += 1) {
      const start = performance.now();
      redactText(text);
      last = performance.now() - start;
      best = Math.min(best, last);
    }
    expect(best).toBeLessThan(100);
  });
});
