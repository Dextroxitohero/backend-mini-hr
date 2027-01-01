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
    // H-3: objetos y arreglos hasta su cierre real.
    [
      'objeto con niveles',
      '{"secret":{"meta":{"id":1},"value":"abc9"}, "n":1}',
      `{"secret":${REDACTED}, "n":1}`,
    ],
    [
      'cierre dentro de un texto',
      'token: {"v":"a}bc9"}, x',
      `token: ${REDACTED}, x`,
    ],
    [
      'comilla escapada dentro de un texto',
      'token: {"v":"a\\"}bc9"}, x',
      `token: ${REDACTED}, x`,
    ],
    [
      'texto que acaba en barra',
      'token: {"v":"a\\\\"}, x "}',
      `token: ${REDACTED}, x "}`,
    ],
    [
      'objeto en JSON escapado',
      '{\\"token\\":{\\"v\\":\\"a\\\\\\"}bc9\\"}, \\"n\\":1}',
      `{\\"token\\":${REDACTED}, \\"n\\":1}`,
    ],
    [
      'arreglo con niveles',
      'tokens=[[1],{"a":["abc9"]}] x',
      `tokens=${REDACTED} x`,
    ],
    [
      'objeto de util.inspect',
      "secret: { a: 'x}', b: `}`, c: 'abc9' }, n",
      `secret: ${REDACTED}, n`,
    ],
    ['apóstrofo suelto', "secret: {it's: abc9} x", `secret: ${REDACTED} x`],
    ['objeto sin cerrar', 'secret: {"a":{"b":1}, abc9', `secret: ${REDACTED}`],
    // H-5: Authorization con otros esquemas.
    ['Authorization', 'Authorization: abc9', `Authorization: ${REDACTED}`],
    [
      'authorizationHeader',
      'authorizationHeader: abc9',
      `authorizationHeader: ${REDACTED}`,
    ],
    [
      'Authorization ApiKey',
      'Authorization: ApiKey abc9 x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'Authorization ApiKey entre comillas',
      'Authorization: ApiKey "abc9\'c d" x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'Authorization codificado',
      'authorization%3A%20ApiKey%20abc9&n=1',
      `authorization%3A%20${REDACTED}&n=1`,
    ],
    [
      'Authorization en JSON',
      '{"authorization":"ApiKey abc9","n":1}',
      `{"authorization":"${REDACTED}","n":1}`,
    ],
    [
      'Authorization Digest',
      'Authorization: Digest a="b c", response="abc9" x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'Authorization AWS4',
      'authorization=AWS4-HMAC-SHA256 Credential=a/b, Signature=abc9 x',
      `authorization=${REDACTED} x`,
    ],
    [
      'Authorization no pasa de la línea',
      'Authorization: abc9\nHost: h',
      `Authorization: ${REDACTED}\nHost: h`,
    ],
    [
      'Authorization Basic se redacta aunque parezca una palabra',
      'Authorization: Basic abcdef x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'Authorization Bearer conserva el esquema',
      'Authorization: Bearer abc9 x',
      `Authorization: Bearer ${REDACTED} x`,
    ],
    // H-5: claves compuestas o codificadas.
    ['password.value', 'password.value=abc9', `password.value=${REDACTED}`],
    [
      '"password.value"',
      '{"password.value":"abc9"}',
      `{"password.value":"${REDACTED}"}`,
    ],
    ['password[]', 'password[]=abc9&n=1', `password[]=${REDACTED}&n=1`],
    ['password[0]', 'password[0]=abc9', `password[0]=${REDACTED}`],
    ['user[password]', 'user[password]=abc9', `user[password]=${REDACTED}`],
    [
      'password[] codificado',
      'password%5B%5D=abc9',
      `password%5B%5D=${REDACTED}`,
    ],
    [
      'user[password] codificado',
      'user%5Bpassword%5D%3Dabc9',
      `user%5Bpassword%5D%3D${REDACTED}`,
    ],
    ['token%5Fhash', 'token%5Fhash=abc9', `token%5Fhash=${REDACTED}`],
    ['api%5Fkey', 'api%5Fkey=abc9', `api%5Fkey=${REDACTED}`],
    ['svix%2Did', 'svix%2Did=abc9', `svix%2Did=${REDACTED}`],
    [
      'contrase%C3%B1a',
      'contrase%C3%B1a=abc9&n=1',
      `contrase%C3%B1a=${REDACTED}&n=1`,
    ],
    [
      'contraseña con doble codificación',
      'contrase%25C3%25B1a=abc9',
      `contrase%25C3%25B1a=${REDACTED}`,
    ],
    [
      'contraseña descompuesta y codificada',
      'contrasen%CC%83a=abc9',
      `contrasen%CC%83a=${REDACTED}`,
    ],
    ['contraseña en latin1', 'contrase%F1a=abc9', `contrase%F1a=${REDACTED}`],
    [
      'contraseña con \\u',
      '"contrase\\u00f1a":"abc9"',
      `"contrase\\u00f1a":"${REDACTED}"`,
    ],
    ['contrasenia', 'contrasenia=abc9', `contrasenia=${REDACTED}`],
    // H-5: Bearer entre corchetes.
    ['Bearer [x]', 'Bearer [abc9] x', `Bearer [${REDACTED}] x`],
    ['Bearer ["x"]', 'Bearer ["abc9"]', `Bearer ["${REDACTED}"]`],
    ['Bearer <x>', 'Bearer <abc9>', `Bearer <${REDACTED}>`],
    // H-6
    ['sufijo con guion', 'secret-key=abc9', `secret-key=${REDACTED}`],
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
    // FIX3, M-1: todos los parámetros, también con listas separadas por punto y coma.
    [
      'AWS4 con SignedHeaders=a;b',
      'Authorization: AWS4-HMAC-SHA256 Credential=AK/20270101/us/s3/aws4_request, SignedHeaders=host;x-amz-date, Signature=abc9 x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'AWS4 sin espacios entre parámetros',
      'Authorization: AWS4-HMAC-SHA256 Credential=a/b,SignedHeaders=a;b;c,Signature=abc9 x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'AWS4 en JSON dentro de otro texto',
      '{"m":"Authorization: AWS4-HMAC-SHA256 Credential=a, SignedHeaders=a;b, Signature=abc9","n":1}',
      `{"m":"Authorization: ${REDACTED}","n":1}`,
    ],
    [
      'AWS4 con encodeURI',
      'Authorization:%20AWS4-HMAC-SHA256%20Credential=a/b,%20SignedHeaders=a;b,%20Signature=abc9 x',
      `Authorization:%20${REDACTED} x`,
    ],
    [
      'AWS4 con +',
      'authorization=AWS4-HMAC-SHA256+Credential=a,+SignedHeaders=a;b,+Signature=abc9&n=1',
      `authorization=${REDACTED}&n=1`,
    ],
    [
      'AWS4 con %3D y %3B',
      'Authorization: AWS4-HMAC-SHA256 Credential%3Da, SignedHeaders%3Da%3Bb, Signature%3Dabc9 x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'AWS4 con encodeURIComponent',
      'authorization%3A%20AWS4-HMAC-SHA256%20Credential%3Da%2C%20SignedHeaders%3Da%3Bb%2C%20Signature%3Dabc9&n=1',
      `authorization%3A%20${REDACTED}&n=1`,
    ],
    [
      'parámetros separados por ;',
      'Authorization: Token token=a;nonce=abc9 x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'parámetros separados por ; con comillas',
      'Authorization: Token token=a;nonce="abc 9"; b=\'c 9\' x',
      `Authorization: ${REDACTED} x`,
    ],
    [
      'un base64 con + y = no arrastra lo que sigue',
      'Authorization: abc+def=, status=401',
      `Authorization: ${REDACTED}, status=401`,
    ],
    [
      'firma suelta',
      'AWS4-HMAC-SHA256 Credential=a, SignedHeaders=a;b, Signature=abc9 x',
      `AWS4-HMAC-SHA256 Credential=${REDACTED}, SignedHeaders=a;b, Signature=${REDACTED} x`,
    ],
    [
      'X-Amz-Signature',
      '/k?X-Amz-Signature=abc9&x=1',
      `/k?X-Amz-Signature=${REDACTED}&x=1`,
    ],
    ['Signature%3D', 'Signature%3Dabc9 x', `Signature%3D${REDACTED} x`],
    // FIX3, L-1: lo que util.inspect antepone a un objeto o arreglo.
    ...[
      "Foo { a: 'abc9' }",
      "foo$1 { a: 'abc9' }",
      "Map(1) { 'a' => 'abc9' }",
      "Set(1) { 'abc9' }",
      "[Object: null prototype] { a: 'abc9' }",
      "[Foo(1): null prototype] [ 'abc9' ]",
      "<ref *1> { a: 'abc9', b: [Circular *1] }",
      "<ref *12> Foo { a: 'abc9' }",
      "Foo [Tag x] { a: 'abc9' }",
      "Foo <Complex prototype> { a: 'abc9' }",
      "Foo(1) [ 'abc9' ]",
      'Uint8Array(1) [ 99 ]',
      'Buffer(2) [Uint8Array] [ 98, 99 ]',
      "[Arguments] [ 'abc9' ]",
      '<Buffer 61 62 63>',
      "[ 'abc9' ]",
    ].map((value) => [
      `util.inspect: ${value}`,
      `{ secret: ${value}, n: 1 }`,
      `{ secret: ${REDACTED}, n: 1 }`,
    ]),
    [
      'util.inspect: texto de varias líneas',
      "{ privateKey: 'abc\\n' +\n    'def9\\n' +\n    'ghi', n: 'a' }",
      `{ privateKey: '${REDACTED}', n: 'a' }`,
    ],
    [
      'tras el valor, [x] no es parte de él',
      'token: abc9 [TokenService]',
      `token: ${REDACTED} [TokenService]`,
    ],
    // FIX3, L-2
    ...[
      'contrase%C3%91a',
      'CONTRASE%c3%91A',
      'contrase%25C3%2591a',
      'contrase%D1a',
      'contrase\\u00d1a',
      'contrase\\\\u00D1a',
      'contrasen\\u0303a',
      'CONTRASEÑA',
      'authorization_code',
      'authorizationCode',
      'authorization-code',
      'authorization%5Fcode',
      'password[a][b][c][d][e]',
      'password.a.b.c.d.e.f.g.h',
      'password%5Ba%5D%5Bb%5D%5Bc%5D%5Bd%5D%5Be%5D',
      'token.token.token.token.token.token',
    ].map((key) => [key, `${key}=abc9&n=1`, `${key}=${REDACTED}&n=1`]),
    ['Bearer%5B', 'Bearer%5Babc9%5D x', `Bearer%5B${REDACTED} x`],
    ['Bearer%28', 'Bearer%28abc9', `Bearer%28${REDACTED}`],
    ['Bearer%3C', 'Bearer%3Cabc9', `Bearer%3C${REDACTED}`],
    ['Bearer%7B', 'Bearer%7Babc9', `Bearer%7B${REDACTED}`],
    [
      'rawHeaders de util.inspect',
      "rawHeaders: [\n  'Host', 'h',\n  'authorization', 'ApiKey abc9',\n  'Accept', '*/*' ]",
      `rawHeaders: [\n  'Host', 'h',\n  'authorization', '${REDACTED}',\n  'Accept', '*/*' ]`,
    ],
    [
      'rawHeaders en JSON',
      '["Cookie","a=b; c=9","Set-Cookie","d=9","Proxy-Authorization","x 9","X-Api-Key","9","X-Auth-Token","9","n","1"]',
      `["Cookie","${REDACTED}","Set-Cookie","${REDACTED}","Proxy-Authorization","${REDACTED}","X-Api-Key","${REDACTED}","X-Auth-Token","${REDACTED}","n","1"]`,
    ],
    [
      'rawHeaders en JSON escapado',
      '[\\"authorization\\",\\"ApiKey 9\\",\\"n\\"]',
      `[\\"authorization\\",\\"${REDACTED}\\",\\"n\\"]`,
    ],
    [
      'rawHeaders codificado',
      '%22authorization%22%2C%22ApiKey%209%22 x',
      `%22authorization%22%2C${REDACTED} x`,
    ],
    // FIX3, L-3
    ['pegado tras el cierre', 'token={a}abc9 x', `token=${REDACTED} x`],
    // FIX3, L-5
    ['"nip"', '{"nip":"12 34","n":1}', `{"nip":"${REDACTED}","n":1}`],
    ['"pin"', '{"pin" : 1234,"n":1}', `{"pin" : ${REDACTED},"n":1}`],
    ['"PIN" con objeto', '{"PIN":{"v":1},"n":1}', `{"PIN":${REDACTED},"n":1}`],
    ['"pin" negativo', '{"pin":-1,"n":1}', `{"pin":${REDACTED},"n":1}`],
    ['"nip" con arreglo', '{"nip":[1,2],"n":1}', `{"nip":${REDACTED},"n":1}`],
    ['\\"nip\\"', '{\\"nip\\":\\"1234\\"}', `{\\"nip\\":\\"${REDACTED}\\"}`],
    ['%22pin%22', '%22pin%22%3A1234 x', `%22pin%22%3A${REDACTED} x`],
    [
      "'pin' =>",
      "Map(1) { 'pin' => '1234' }",
      `Map(1) { 'pin' => '${REDACTED}' }`,
    ],
    // FIX3: Cookie en texto libre.
    ['Cookie', 'Cookie: abc9 x', `Cookie: ${REDACTED} x`],
    [
      'Cookie con pares',
      'Cookie: a=b&c=1; d="e 9"; f=g== x',
      `Cookie: ${REDACTED} x`,
    ],
    ['Cookie con & en el nombre', 'Cookie: a&b=9 x', `Cookie: ${REDACTED} x`],
    [
      'Cookie con , en el valor',
      'Cookie: a=b,c9; d=9 x',
      `Cookie: ${REDACTED} x`,
    ],
    [
      'Set-Cookie con varias cookies',
      'Set-Cookie: a=9; Expires=Wed, 09 Jun 2027 10:18:14 GMT; Secure, b=9; HttpOnly\nHost: h',
      `Set-Cookie: ${REDACTED}\nHost: h`,
    ],
    [
      'Cookie y otra frase',
      'Cookie: abc9, falta b',
      `Cookie: ${REDACTED}, falta b`,
    ],
    ['Cookie en query', '?cookie=abc9&p=2', `?cookie=${REDACTED}&p=2`],
    [
      'Cookie codificada',
      'Cookie%3A%20a%3D9%3B%20b%3D9 x',
      `Cookie%3A%20${REDACTED} x`,
    ],
    [
      'cookie en JSON',
      '{"cookie":"a=b; c=9","n":1}',
      `{"cookie":"${REDACTED}","n":1}`,
    ],
    [
      'cookies de util.inspect',
      "{ cookies: { a: '9' } }",
      `{ cookies: ${REDACTED} }`,
    ],
    ['cookieHeader', 'cookieHeader: a=9', `cookieHeader: ${REDACTED}`],
    ['Cookie con ; de más', 'Cookie: a=b;; ;c=9 x', `Cookie: ${REDACTED} x`],
    [
      'Expires con un día de una cifra',
      'Set-Cookie: a=b; Expires=Wed, 9 Jun 2027 10:18:14 GMT, c=9 x',
      `Set-Cookie: ${REDACTED} x`,
    ],
    [
      'util.inspect: acentos graves',
      '{ secret: `it\'s "abc 9`, n: 1 }',
      `{ secret: \`${REDACTED}\`, n: 1 }`,
    ],
    [
      'rawHeaders con salto escrito',
      '[\\n "authorization",\\n "ApiKey 9"]',
      `[\\n "authorization",\\n "${REDACTED}"]`,
    ],
    [
      'una cita que acaba tras la clave',
      'usa `token:` para `x`',
      `usa \`token:${REDACTED} para \`x\``,
    ],
    [
      'authorization%5Fcode no lleva esquema',
      'authorization%5Fcode=abc9 x',
      `authorization%5Fcode=${REDACTED} x`,
    ],
    [
      'la última clave de una ruta con :',
      'token.token: abc9',
      `token.token: ${REDACTED}`,
    ],
    // FIX3 r2, H-1: la cookie no absorbe la clave que la sigue.
    ...[
      ['cookie: a=1; authorization: ApiKey 9', 'cookie: R; authorization: R'],
      ['cookie=a=1; authorization=ApiKey 9', 'cookie=R; authorization=R'],
      ['cookie: none; password: 9', 'cookie: R; password: R'],
      ['falta cookie: Authorization: ApiKey 9', 'falta cookie: R R'],
      ['cookies: token: 9', 'cookies: R R'],
      ['cookie: a=1;authorization:ApiKey 9', 'cookie: R;authorization:R'],
      ['cookie: a=1, authorization: ApiKey 9', 'cookie: R, authorization: R'],
      ['cookie: a=1, authorization=ApiKey 9', 'cookie: R, authorization=R'],
      ['cookie: a=1\nauthorization: ApiKey 9', 'cookie: R\nauthorization: R'],
      ['cookie: a=password: 9 x', 'cookie: R R x'],
      ['cookie: a=1; secret: "9 9"; n', 'cookie: R; secret: "R"; n'],
      ['cookie: a=1; secret={"v":"9"} x', 'cookie: R; secret=R x'],
      [
        'cookie: a=1; x-api-key: 9; host: h',
        'cookie: R; x-api-key: R; host: h',
      ],
      ['cookie: a=1; X-Amz-Signature: 9', 'cookie: R; X-Amz-Signature: R'],
      [
        'cookie: a=1; host: h; authorization: ApiKey 9; x-api-key: 9',
        'cookie: R; host: h; authorization: R; x-api-key: R',
      ],
      [
        'set-cookie: a=1; Path=/; authorization: Digest b="9", c=9; password: 9',
        'set-cookie: R; authorization: R; password: R',
      ],
      // Los pares que siguen a una clave con = aún son de la cookie.
      [
        'cookie: a=1; authorization=ApiKey 9; b=9 x',
        'cookie: R; authorization=R; R x',
      ],
      [
        'cookie: a=1; authorization=ApiKey 9, b=9 x',
        'cookie: R; authorization=R, R x',
      ],
      [
        'cookie: a=1; authorization=ApiKey 9; b=9; password: 9',
        'cookie: R; authorization=R; R; password: R',
      ],
      [
        'cookie: a=1; authorization=ApiKey 9, falta b',
        'cookie: R; authorization=R, falta b',
      ],
      ['cookie: a=1; password: 9; visto', 'cookie: R; password: R; visto'],
      [
        'cookie: a=1; authorization=ApiKey 9; host: h',
        'cookie: R; authorization=R; host: h',
      ],
      [
        'cookie: a=1;authorization:ApiKey 9; visto',
        'cookie: R;authorization:R; visto',
      ],
      ['cookie: a=1;secret%3A{"v":"9"}; visto', 'cookie: R;secret%3AR; visto'],
      // Una clave que acaba dentro de la cookie no la corta.
      ['cookie: a=1; csrf_token=9; b=9 x', 'cookie: R x'],
      ['cookie: cookie: 9 x', 'cookie: R R x'],
      ['cookie:a;cookie:b;authorization=ApiKey 9', 'cookie:R;authorization=R'],
      ['cookie=cookie=x-api-key: 9', 'cookie=R R'],
      ['cookie: a; cookie={"v":"9"} x', 'cookie: R; cookie=R x'],
      // r3, H-2: una clave pegada a un valor puede ser parte del secreto.
      ['authorization: 9token: 9', 'authorization: R'],
      ['authorization=9token: ;', 'authorization=R ;'],
      ['cookie: {a: 1}token: 9', 'cookie: R R'],
      ['token={a: 1}; secret=b', 'token=R; secret=R'],
      ['token=secret: 9', 'token=R R'],
      ['authorization: ApiKey 9token: 9', 'authorization: R R'],
      ['authorization=token: token: 9', 'authorization=R R'],
      ['authorization: 9%20a=falta 9 x', 'authorization: R x'],
      ['authorization: Digest a=1, b=c;nonce="9 9" x', 'authorization: R x'],
      // Tampoco la absorbe Authorization.
      [
        'authorization: Token a=1; x-authorization=ApiKey 9',
        'authorization: R',
      ],
      ['authorization: Token a=1; secret={"v":"9"} x', 'authorization: R x'],
    ].map(([input, expected]) => [
      input,
      input,
      expected.replace(/(?:\b|(?<=%3A))R(?![a-z]*:\w)/g, REDACTED),
    ]),
    // FIX3 r2, M-1: la forma de util.inspect.
    ...[
      ["{ pin: '12 34', n: 1 }", "{ pin: 'R', n: 1 }"],
      ['{ n: 1, nip: 1234 }', '{ n: 1, nip: R }'],
      ['Foo {\n  nip: "12 34",\n  n: 1 }', 'Foo {\n  nip: "R",\n  n: 1 }'],
      ['{\\n  pin: -12, n: 1 }', '{\\n  pin: R, n: 1 }'],
      ['{ PIN: `1 2`, n: 1 }', '{ PIN: `R`, n: 1 }'],
      ["{pin:\\'1 2\\'}", "{pin:\\'R\\'}"],
    ].map(([input, expected]) => [
      input,
      input,
      expected.replace(/\bR\b/g, REDACTED),
    ]),
    // FIX3 r2, L-2: entre comillas, la misma lista que en un objeto.
    ...[
      ...[
        'userPin',
        'pin_code',
        'otp',
        'smsOtp',
        'curp',
        'RFC',
        'nss',
        'clabe',
      ],
      ...[
        'signature',
        'X-Amz-Signature',
        'sessionId',
        'redis url',
        'biometría',
      ],
      ...['clave', 'huella', 'DATABASE_URL', 'pass'],
    ].map((key) => [
      `"${key}"`,
      `{"${key}":"1 2","n":1}`,
      `{"${key}":"${REDACTED}","n":1}`,
    ]),
    ['"otp" numérico', '{"otp" : 1234,"n":1}', `{"otp" : ${REDACTED},"n":1}`],
    ['\\"curp\\"', '{\\"curp\\":\\"1 2\\"}', `{\\"curp\\":\\"${REDACTED}\\"}`],
    [
      "'otp' =>",
      "Map(1) { 'otp' => { a: 1 } }",
      `Map(1) { 'otp' => ${REDACTED} }`,
    ],
    [
      'varias claves codificadas',
      '%22n%22%3A%221%22%2C%22otp%22%3A%2212%22 x',
      `%22n%22%3A%221%22%2C%22otp%22%3A${REDACTED} x`,
    ],
    [
      'X-Amz-Signature: x',
      'X-Amz-Signature: abc9 x',
      `X-Amz-Signature: ${REDACTED} x`,
    ],
    [
      'X-Amz-Signature%3A',
      'X-Amz-Signature%3A%20abc9 x',
      `X-Amz-Signature%3A%20${REDACTED} x`,
    ],
    // FIX3 r2, L-3
    [
      'signature con comillas',
      'signature="abc9" x',
      `signature="${REDACTED}" x`,
    ],
    [
      'x-session y svix en un arreglo',
      '["X-Session","9","svix-id","9"]',
      `["X-Session","${REDACTED}","svix-id","${REDACTED}"]`,
    ],
  ])('redacta solo el fragmento: %s', (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  // FIX3 r3: textos en los que una versión de FIX3 mostraba más que la de FIX2
  // (54bfdda). Cada S0, S1... es un secreto que aquella redactaba.
  it.each([
    // H-2: el secreto contiene una palabra sensible.
    'login failed: password=S0ecret123: invalid credentials',
    'password=Secret123S0: invalid credentials',
    'password=MyPasswordS0: invalid credentials',
    'token=secret_S0: unauthorized',
    'x-api-key: secret_S0: unauthorized',
    'Authorization: ApiKey secret_S0: unauthorized',
    '/a?token=secret_S0: 401 Unauthorized',
    'password=ContraseñaS0: access denied',
    'password=S0token= x',
    'secret: S0password = x',
    'token=S0secret" x',
    'pwd=S0-token-S1: "no vale"',
    'password=S0cookie: x',
    'password=S0authorization: a b',
    'authorization=S0secret_S1: x',
    // H-1: una cookie absorbía la clave siguiente.
    'cookie: a=1; authorization: ApiKey S0',
    'cookie=a=1; authorization=ApiKey S0',
    'cookie: none; password: S0',
    'falta cookie: Authorization: ApiKey S0',
    'cookies: token: S0',
    'cookie: { pin: 1 }secret="S0"',
    'cookie=cookie=x-api-key: S0',
    'cookie: "token":S0',
    'cookie: \\"token\\":S0',
    'cookie="a} token":"S0. ',
    "cookie='a authorization=' S0} ",
    // r2, L-1: la cookie se reanudaba en una comilla escapada.
    'cookie: a=1; authorization=ApiKey S0; \\"password\\":\\"S1\\"',
    // Claves encadenadas, y el secreto pegado a la siguiente.
    'token=authorization=authorization: secret={"v":"S0"}',
    'token: authorization=authorization: Cookie=password={"v":"S0"}',
    'password=authorization=x-api-key: token: S0',
    'authorization=authorization: token: token: S0',
    'authorization: authorization: %3B%20csrf_token="S0"',
    'secret=authorization=token=authorization=token: authorization: S0',
    'Authorization: a b=S0',
    'Authorization: a b=S0, S1csrf_token= x',
    'Authorization: Token token=,S0secret= ',
    'authorization=ApiKey S0Path=/, S1csrf_token= ',
    'authorization=S0%20token=falta S1',
    'authorization: S0%20b=S1 b=S2',
    'authorization: S0token:  ',
    'authorization=b=S0cookie: ',
    // Una clave nueva no se lleva la @ de una URL.
    'redis://u:S0cookie=@h',
    'redis://u:S0cookie=a@h x',
    'redis://u:S0signature=a@h x',
    'redis://a:b@h redis://u:S0cookie=a@h x',
    'https://u:S0@h/?cookie=S1&token=a@b',
    'cookie=redis://u:&S0@h x',
    'redis://u:user[password]=@hS0',
    'Basic %5Bsecret=S0',
    'Bearer %5B"password":S0',
    'Bearer%5Btoken: S0',
    'Bearer%5BBearer S0',
    'authorization=`S0` S1',
    'Authorization: Token a=";Signature=: S0',
    'Authorization: Token a="S0=,a=1\'S1',
    'svix-id: Authorization: Token redis://u:;S0@h',
    'cookie=a; token="b, S0token="token: ',
    'password=token="a secret=" S0',
    'token=`a`S0',
    'redis://u:cookie=token=x@hS0',
    'authorization: ``S0 S1',
    'Basic Basic token=S0',
  ])('no muestra nada que ya se redactaba: %s', (text) => {
    expect(redactText(text)).not.toMatch(/S\d/);
  });

  it('un tramo redactado dentro de otro no repite la marca', () => {
    expect(redactText('token=secret={"v":"x"} y')).toBe(`token=${REDACTED} y`);
    expect(redactText('password=aSecret1: no vale')).toBe(
      `password=${REDACTED} ${REDACTED} vale`,
    );
  });

  it('una clave dentro de un texto entre comillas no se lleva lo que sigue', () => {
    expect(redactText('{"secret":"mal token:","n":"visto"}')).toBe(
      `{"secret":"${REDACTED}","n":"visto"}`,
    );
  });

  it('si los valores se solapan demasiado, redacta el resto', () => {
    const text = `visto cookie:${'a;cookie:'.repeat(5_000)}x fin`;
    expect(redactText(text)).toBe(
      `visto cookie:${REDACTED};cookie:${REDACTED}`,
    );
  });

  it('una clave entre comillas puede medir 100 caracteres, no más', () => {
    const key = `${'a'.repeat(96)}_otp`;
    expect(redactText(`"${key}":"x"`)).toBe(`"${key}":"${REDACTED}"`);
    expect(redactText(`"a${key}":"x"`)).toBe(`"a${key}":"x"`);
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
    // H-7: ningún base64 mide 4n+1, aunque Node lo decodifique con `:`.
    'Basic ajpha',
    '[TokenService]: falló',
    'token.service.js: sin permiso',
    'authorization.guard.ts:10:5',
    'AuthorizationGuard: permiso denegado',
    'falta la cabecera Authorization',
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
    'pin: 1234 y nip: 1234 en una frase',
    'falta el "pin": revisa el formulario',
    'campos "nip", "pin" y "email"',
    '{"snippet":"x","pinned":1,"spin":2}',
    'falta la cabecera Cookie',
    'CookieParser: no hay sesión',
    'cookie.parser.js:12:5',
    'token.a.b.c.d.e.service.js: sin permiso',
    'campos ["password","email"]',
    'cabecera "authorization", obligatoria',
    "[ 'Host', 'h.test', 'Accept', '*/*' ]",
    'invalid signature: se esperaba otra',
    'usa el grant authorization_code',
    "error: Foo { a: 'x' }",
    // FIX3 r2
    '{"options":"x","pinned":"y","recordsNumber":1,"footprint":"z","path":"/a"}',
    "{ spinner: 1, pinned: '2', snippet: 'x', turnip: 3 }",
    'spinner: 1',
    'elige { pin: cualquiera }',
    '{ a: 1 } pin: 1234',
    'falta el "otp": revisa el formulario',
    'campos "otp","curp" y "rfc"',
    '{"otpEnabled":true,"otp":null}',
    "options: { path: '/a', method: 'GET' }",
    'Signature: no válida',
    'falta password:\nrevisa el formulario',
    'campos %22otp%22%2C%22n%22%3A1',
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
    const text = `Bearer abc9 ${'c '.repeat(size / 2)}`;
    const out = redactText(text);
    expect(out).toMatch(/^Bearer \[REDACTED\] (?:c )+…\[truncado: \d+ c/);
    expect(out.length).toBeLessThan(MAX_STRING_LENGTH + 50);
    expect(redactText('a '.repeat(MAX_SCANNED_LENGTH))).toBe(
      `${'a '.repeat(MAX_STRING_LENGTH / 2)}…[truncado: ${2 * MAX_SCANNED_LENGTH - MAX_STRING_LENGTH} caracteres]`,
    );
  });

  it('un token partido por el límite de examen no queda a la vista', () => {
    const head = 'password="';
    const pad = 'x'.repeat(MAX_SCANNED_LENGTH - head.length - 15);
    const text = `${head}${pad}" https://u:abc9@h`;
    expect(redactText(text)).toMatch(
      /^password="\[REDACTED\]" …\[truncado: \d+ caracteres\]$/,
    );
  });

  // H-8: lo redactado supera 8192 por poco y el secreto partido empieza antes.
  it.each([
    ['URL', 'https://u:SECRETO', '@h'],
    ['JWT', 'eyJhbGciOiSECRETO', '.e30.x'],
    ['Basic', 'Basic secreto', 'dTpw'],
  ])('el corte no deja el principio de un secreto partido: %s', (_n, a, b) => {
    const visible = 'y '.repeat((MAX_STRING_LENGTH - 60) / 2);
    const head = 'password="';
    const size = MAX_SCANNED_LENGTH - visible.length - head.length - 2;
    const filler = 'x'.repeat(size - a.length - 40);
    const split = a + 's'.repeat(40);
    const text = `${visible}${head}${filler}" ${split}${b}`;
    expect(text.slice(0, MAX_SCANNED_LENGTH).endsWith(split)).toBe(true);
    const out = redactText(text);
    expect(out).not.toMatch(/secreto|sss/i);
    expect(out.startsWith(`${visible}password="${REDACTED}"`)).toBe(true);
  });

  // FIX3, L-3: el tramo sin registrar empieza en el último corte, sea cual sea.
  it.each(['<', '>', "'", '"', ' '])(
    'lo anterior a %p se registra aunque el texto no se examine entero',
    (cut) => {
      const head = `password="${'x'.repeat(MAX_SCANNED_LENGTH - 100)}" visto${cut}`;
      expect(redactText(head + 's'.repeat(500))).toMatch(
        new RegExp(
          `^password="\\[REDACTED\\]" visto${cut}…\\[truncado: \\d+ c`,
        ),
      );
    },
  );

  it('un único tramo sin examinar del todo deja solo la marca', () => {
    const size = MAX_SCANNED_LENGTH + 5;
    expect(redactText('a'.repeat(size))).toBe(`[truncado: ${size} caracteres]`);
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
    ['token={ anidados', `token=${fill('{')}`],
    ['token={ y cierres', `token=${fill('{}')}`],
    ['token={ y textos', `token={${fill('"a"')}`],
    ['token={ y barras', `token={${fill('\\')}`],
    ['token={ y comillas escapadas', `token={"${fill('\\"')}`],
    ['token={} repetido', fill('token={} ')],
    ['token. repetido', fill('token.')],
    ['token. y una palabra larga', `token.${fill('a')}`],
    ['token.a repetido', fill('token.a')],
    ['token[ repetido', fill('token[')],
    ['token] repetido', fill('token]')],
    ['token[a] repetido', fill('token[a]')],
    ['token%5B repetido', fill('token%5B')],
    ['authorization: repetido', fill('authorization: ')],
    ['authorization y espacios', `authorization: a${fill(' ')}`],
    ['authorization y parámetros', `authorization: a ${fill('b=c,')}`],
    ['authorization y comillas', fill('authorization: a b="')],
    ['authorization: bearer repetido', fill('authorization: bearer ')],
    ['bearer [ repetido', fill('bearer [')],
    ['bearer%5B repetido', fill('bearer%5B')],
    ['token y ruta larga', `token${fill('.a')}`],
    ['token y corchetes', `token${fill('[a]')}`],
    ['token y %5Ba%5D', `token${fill('%5Ba%5D')}`],
    ['token.token- repetido', fill('token.token-')],
    ['token y ruta con =', fill('token.a.b.c.d.e= ')],
    ['authorization y ;', `authorization: a b=${fill(';c')}`],
    ['authorization y ;c=', `authorization: a b=${fill(';c=')}`],
    ['authorization y ; solos', `authorization: a b=${fill(';')}`],
    ['authorization y %20', `authorization: a${fill('%20')}`],
    ['authorization y +', `authorization: a${fill('+')}`],
    ['authorization y guiones', `authorization: a b=c;${fill('a-')}`],
    ['cookie: repetido', fill('cookie: ')],
    ['cookie y pares', `cookie: ${fill('a=b; ')}`],
    ['cookie y comas', `cookie: a=${fill('b,')}`],
    ['cookie y espacios', `cookie: a=b${fill(' ')}`],
    ['cookie y una palabra larga', `cookie: a=b,${fill('a')}`],
    ["'cookie' y saltos escritos", `'cookie'${fill('\\n')}`],
    ['cookie y ;', `cookie: a${fill(';')}`],
    ['cookie: y claves', `cookie: ${fill('token=a;')}`],
    ['cookie: y cookies', `cookie:${fill('a;cookie:')}`],
    ['cookie: y cookies con final', `cookie:${fill('a;cookie:')} x`],
    ['cookie: y authorization', `cookie: ${fill('authorization=a%20b=c;')}`],
    [
      'cookie: y authorization con espacio',
      `cookie: ${fill('authorization=a b;')}`,
    ],
    ['cookie: y pares tras cada clave', fill('cookie: a=1; token= "b"; c=d; ')],
    ['cookie: y rutas', `cookie: ${fill('token.a;')}`],
    ['cookie: y objetos cerrados', `cookie: ${fill('token={}')}`],
    ['token= y token=, con final', `${fill('token=')}a token: x`],
    ['cookie: y cookies con objetos', `cookie:${fill('cookie:{')}`],
    ['cookie: y una ruta larga', `cookie: ${fill('.token')}`],
    ['cookie: ;;; y una clave', `cookie: a${fill(';')}password: x`],
    ['cookie: guiones y una clave', `cookie: ${fill('-')}password: x`],
    ['cookie: y nombres con :', `cookie: a${fill(';b:c')}`],
    ['authorization y claves', `authorization: a ${fill('token=c,')}`],
    ['{ pin repetido', fill('{ pin')],
    ['{ espacios y pin', `{${fill(' ')}pin: 1`],
    ['{ y saltos escritos', `{${fill('\\n')}pin: 1`],
    ['solo espacios y pin', fill('      pin')],
    ['pin: 1 repetido', fill(',pin:1')],
    ['"otp": repetido', fill('"otp":')],
    ['"a": repetido', fill('"a":1')],
    ['"a"a repetido', fill(`"${'a'.repeat(99)}`)],
    ['"a" y espacios', fill(`"a"${' '.repeat(5000)}`)],
    ['%22a repetido', fill('%22a')],
    ['%22 repetido', fill('%22')],
    ['"otp":{ repetido', fill('"otp":{')],
    ['password=Secret: repetido', fill('password=Secret: ')],
    ['password=Secret: sin espacios', fill('password=Secret:')],
    ['authorization= y listas', fill('authorization=a%20b=c,d=e;')],
    ['cookie: con objetos y claves', `cookie: {${fill('token:{a:1},')}`],
    ['cookie: con objetos anidados', `cookie: ${fill('{token:')}`],
    ['cookie: entre comillas con claves', `cookie: "${fill('token=a ')}"`],
    ['cookie: y comillas de otra clave', `cookie: "${fill("token='a ")}"`],
    ['cookie: ; y comillas escapadas', `cookie: a;token=b${fill('; \\"')}`],
    ['URL con cookie=', fill('://u:cookie=a@h ')],
    ['URL con muchas cookie=', `://u:${fill('cookie=')}@h`],
    ['Foo {token= repetido', fill('Foo {token=')],
    ['{pin:1 repetido', fill('{pin:1 ')],
    ['token=<Buffer repetido', fill('token=<Buffer ')],
    ['token=` repetido', fill('token=`a ')],
    ['basic repetido con %5B', fill('basic%5B')],
    ['signature= repetido', fill('signature=')],
    ['signature y barras', `signature=${fill('\\')}`],
    ["'x- repetido", fill("'x-")],
    ["'x-token repetido", `'x-${fill('token')}`],
    ["'cookie' y espacios", `'cookie'${fill(' ')}`],
    ["'cookie', repetido", fill("'cookie', ")],
    ['"pin" y espacios', `"pin"${fill(' ')}`],
    ['"pin": repetido', fill('"pin":')],
    ['barras y comillas', `${fill('\\')}"pin"`],
    ['secret: Foo repetido', fill('secret: Foo ')],
    ['secret: y una palabra larga', `secret: ${fill('a')} {`],
    ['secret: <Buffer', `secret: <Buffer ${fill('61 ')}`],
    ['textos unidos con +', `secret: ${fill("'a' +\n")}`],
    ['contrase y barras', `contrase${fill('\\')}`],
  ])('1 MiB adversarial en menos de 1 s: %s', (_name, text) => {
    // El límite es holgado porque una expresión catastrófica tarda muchos
    // segundos con 1 MiB, y el mejor de varios mide el algoritmo, no la carga de
    // la máquina. Repetir no mejora un coste cuadrático, así que se corta.
    let best = Infinity;
    let last = 0;
    for (let i = 0; i < 5 && best >= 1_000 && last < 5_000; i += 1) {
      const start = performance.now();
      redactText(text);
      last = performance.now() - start;
      best = Math.min(best, last);
    }
    expect(best).toBeLessThan(1_000);
  });
});
