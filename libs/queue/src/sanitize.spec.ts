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
    // BE-01-FIX-03 (probe de QA de BE-01-FIX-02).
    [
      'userinfo con @ sin codificar: hasta la última @',
      `connect redis://usuario-sint:clave@sintetica@redis.example.test:6379`,
      `connect redis://${REDACTED}@redis.example.test:6379`,
    ],
    [
      'userinfo con / en la contraseña',
      'connect redis://:clave/sintetica@redis.example.test',
      `connect redis://${REDACTED}@redis.example.test`,
    ],
    [
      'userinfo con @ y / a la vez, entre comillas',
      `url "redis://u:a@b/c@redis.example.test" inválida`,
      `url "redis://${REDACTED}@redis.example.test" inválida`,
    ],
    [
      'valor entre comillas dobles con espacios',
      'password: "clave sintetica con espacios"',
      `password: "${REDACTED}"`,
    ],
    [
      'valor entre comillas simples con espacios',
      "secret='clave sintetica con espacios' fin",
      `secret='${REDACTED}' fin`,
    ],
    [
      'JSON con comilla escapada y espacios dentro del valor',
      `{"password":"clave \\"sint\\" etica","user":"u-sint"}`,
      `{"password":"${REDACTED}","user":"u-sint"}`,
    ],
    [
      'comilla sin cerrar: se redacta hasta el final',
      'token: "clave sintetica sin cierre',
      `token: "${REDACTED}"`,
    ],
    // BE-01-FIX-04 (probe de QA de BE-01-FIX-03).
    [
      'userinfo con ? en la contraseña',
      'connect redis://usuario-sint:clave?sintetica@redis.example.test:6379',
      `connect redis://${REDACTED}@redis.example.test:6379`,
    ],
    [
      'userinfo con # en la contraseña',
      'smtps://buzon-sint:clave#sintetica@smtp.example.test:465/ falló',
      `smtps://${REDACTED}@smtp.example.test:465/ falló`,
    ],
    [
      'HTTP con usuario:clave y ? # en la contraseña',
      'GET https://usuario-sint:clave?sint#etica@api.example.test/x',
      `GET https://${REDACTED}@api.example.test/x`,
    ],
    [
      'JSON escapado con espacios en el valor',
      String.raw`{"body":"{\"password\":\"clave sintetica 1\",\"user\":\"u-sint\"}"}`,
      String.raw`{"body":"{\"password\":\"***\",\"user\":\"u-sint\"}"}`,
    ],
    [
      'JSON escapado dos veces',
      String.raw`{\\\"token\\\":\\\"clave sintetica\\\",\\\"n\\\":1}`,
      String.raw`{\\\"token\\\":\\\"***\\\",\\\"n\\\":1}`,
    ],
    [
      'JSON escapado con una comilla dentro del valor',
      String.raw`{\"secret\":\"clave \\\"sint\\\" etica\",\"n\":1}`,
      String.raw`{\"secret\":\"***\",\"n\":1}`,
    ],
    [
      'JSON escapado sin cerrar: se redacta hasta el final',
      String.raw`{\"password\":\"clave sintetica`,
      String.raw`{\"password\":\"***\"`,
    ],
    [
      'JSON escapado con valor sin comillas',
      String.raw`{\"access_token\":12345678,\"n\":1}`,
      String.raw`{\"access_token\":***,\"n\":1}`,
    ],
    // BE-01-FIX-05 (LOW-1 de QA de BE-01-FIX-04).
    [
      'HTTP con contraseña de dígitos seguidos de ?',
      'GET https://usuario-sint:1234?clave@api.example.test/x',
      `GET https://${REDACTED}@api.example.test/x`,
    ],
    [
      'HTTP con contraseña de dígitos seguidos de #',
      'GET http://usuario-sint:12#cla=ve@api.example.test/x',
      `GET http://${REDACTED}@api.example.test/x`,
    ],
    [
      'HTTP con contraseña que parece un puerto y sigue con / y ?',
      'GET https://usuario-sint:1234/cla?ve@api.example.test',
      `GET https://${REDACTED}@api.example.test`,
    ],
    [
      'HTTP con token sin : que contiene ?',
      'GET https://tok?en-sint@api.example.test/x',
      `GET https://${REDACTED}@api.example.test/x`,
    ],
    [
      'HTTP con un correo como usuario y / ? en la contraseña',
      'GET https://persona@example.test:cla/ve?sint@api.example.test/x',
      `GET https://${REDACTED}@api.example.test/x`,
    ],
    [
      'comilla sin cerrar que acaba en barra',
      'token: "clave sintetica\\',
      `token: "${REDACTED}"`,
    ],
    [
      'URL con credenciales dentro de la query de otra',
      'GET https://proxy.example.test/x?u=https://u-sint:clave@h.example.test',
      `GET https://proxy.example.test/x?u=https://${REDACTED}@h.example.test`,
    ],
    // BE-01-FIX-05 ronda 2 (QA): @ sin codificar en el valor de una clave.
    [
      'clave sensible en la query de un host sin ruta, con @ en el valor',
      'GET https://api.example.test?password=cla@ve-sint → 401',
      `GET https://api.example.test?password=${REDACTED} → 401`,
    ],
    [
      'lo mismo en el fragmento',
      'https://api.example.test#access_token=ab@SECRETO',
      `https://api.example.test#access_token=${REDACTED}`,
    ],
    [
      'lo mismo con puerto',
      'https://api.example.test:8080?password=cla@ve-sint',
      `https://api.example.test:8080?password=${REDACTED}`,
    ],
    [
      'lo mismo con varias @',
      'https://api.example.test?password=c@la@ve@sint',
      `https://api.example.test?password=${REDACTED}`,
    ],
    [
      'lo mismo con más parámetros detrás',
      'https://api.example.test?password=cla@ve-sint&page=2',
      `https://api.example.test?password=${REDACTED}&page=2`,
    ],
    [
      'lo mismo con más parámetros delante',
      'https://api.example.test?page=2&token=cla@ve-sint',
      `https://api.example.test?page=2&token=${REDACTED}`,
    ],
    [
      'correo tras la clave: se redacta hasta la última @',
      'https://api.example.test?password=cla@ve-sint&email=a@correo.test',
      `https://${REDACTED}@correo.test`,
    ],
    [
      'con puerto, ruta y clave separada por :',
      'https://api.example.test:8080/x?token:cla@ve-sint',
      `https://api.example.test:8080/x?token:${REDACTED}`,
    ],
    [
      'con un correo como usuario y clave sensible en la query',
      'https://a@example.test:cla/x?token=cla@ve-sint',
      `https://${REDACTED}@example.test:cla/x?token=${REDACTED}`,
    ],
    [
      'URL con credenciales como valor de la clave y otra @ detrás',
      'https://h.example.test?api-key=redis://u:c@la?x@ve&email=a#b@SECRETO',
      `https://h.example.test?api-key=${REDACTED}`,
    ],
    [
      'barra ante un salto de línea dentro de comillas: hasta el final',
      'password="cla\\\nve" token"=".SECRETO',
      `password="${REDACTED}"`,
    ],
    [':// sin esquema', '://token=a@SECRETO', `://token=${REDACTED}`],
    [
      'esquema pegado a otra palabra',
      'url_redis://u-sint:clave@h.example.test 1x://token=a@SECRETO',
      `url_redis://${REDACTED}@h.example.test 1x://token=${REDACTED}`,
    ],
  ])('%s', (_caso, input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it('no altera mensajes sin credenciales', () => {
    const msg = 'SMTP no disponible: timeout tras 3000 ms en smtp.example.test';
    expect(redactSecrets(msg)).toBe(msg);
  });

  it('una @ en la query no se toma como userinfo (caso negativo)', () => {
    const msg =
      'GET https://api.example.test/x?email=persona@example.test devolvió 500';
    expect(redactSecrets(msg)).toBe(msg);
  });

  it.each([
    'GET http://api.example.test:8080/x?email=persona@example.test → 500',
    'GET https://api.example.test/a:b?email=persona@example.test',
    'GET https://api.example.test/x#persona@example.test',
    'GET http://api.example.test:8080 falló; avisar a persona@example.test',
    'GET http://[::1]:8080/x?email=persona@example.test',
    'token caducado; la api-key no existe',
    'eyJcorto.ab.cd no es un JWT',
    String.raw`{\"user\":\"u-sint\",\"note\":\"sin credenciales\"}`,
  ])('no toca URLs con puerto ni JSON escapado inocuo: %s', (msg) => {
    expect(redactSecrets(msg)).toBe(msg);
  });

  it('el userinfo no cruza espacios ni comillas hacia otro token', () => {
    expect(
      redactSecrets(
        'redis://redis.example.test:6379 avisar a persona@example.test',
      ),
    ).toBe('redis://redis.example.test:6379 avisar a persona@example.test');
  });
});

describe('coste del saneado (ReDoS, BE-01-FIX-05)', () => {
  const LENGTH = 4_096;
  const fill = (unit: string, length = LENGTH) =>
    unit.repeat(Math.ceil(length / unit.length)).slice(0, length);

  // Sin milisegundos fijos (BE-01-FIX-12): la vara de medir es una expresión
  // cuadrática a propósito (reintenta desde cada inicio), ejecutada en la misma
  // máquina y a la vez. Recorre la mitad de caracteres que el mensaje, así que
  // cuesta la cuarta parte que otra igual sobre el mensaje entero: con el tope en
  // 2 falla lo que llegue a la mitad de ese coste cuadrático.
  // No se compara N con k·N: `a://` ya crece más que lineal, aunque con un coste
  // muy pequeño, y su razón se confundiría con la de una regresión.
  const QUADRATIC = /[\w.-]*token/i;
  const MAX_RELATIVE_COST = 2;
  // Un coste cúbico tarda unos 10 s por llamada con 4096 caracteres: se descarta
  // antes con mensajes cortos, donde supera la referencia cientos de veces.
  const SHORT_LENGTH = LENGTH / 4;
  const MAX_SHORT_RELATIVE_COST = 20;

  const elapsed = (run: () => void) => {
    const start = performance.now();
    run();
    return performance.now() - start;
  };

  /**
   * Lo que cuesta sanear el peor mensaje en relación con la referencia, cada uno
   * por su mejor ronda: la carga de la máquina solo puede añadir tiempo, nunca
   * quitarlo. Si supera `max`, mide más rondas antes de darlo por malo; un coste
   * cuadrático de verdad lo supera también en la mejor (QA BE-12-007-FIX, Q-4).
   */
  const relativeCost = (
    messages: string[],
    length: number,
    max: number,
  ): number => {
    const MIN_ROUNDS = 7;
    const MAX_ROUNDS = 40;
    const reference = 'a'.repeat(length / 2);
    const errors = messages.map((message) => new Error(message));
    const best = errors.map(() => Infinity);
    let base = Infinity;
    let cost = Infinity;
    for (
      let round = 0;
      round < MIN_ROUNDS || (cost >= max && round < MAX_ROUNDS);
      round += 1
    ) {
      base = Math.min(
        base,
        elapsed(() => QUADRATIC.test(reference)),
      );
      errors.forEach((error, i) => {
        best[i] = Math.min(
          best[i],
          elapsed(() => sanitizeError(error)),
        );
      });
      cost = Math.max(...best) / base;
    }
    return cost;
  };

  // Antes: `token` repetido, unos 10 s.
  it.each([
    'token',
    'password',
    'api_key',
    'token.',
    'token-',
    'a',
    'a.',
    'a://',
    'http://a/?',
    'http://u:1/',
    'http://a?token=',
    'http://a?',
    'token\\',
    'token" ',
    'token:"\\',
    'token   =   &',
    'token:\\"x',
    'basic ',
    'eyJaaaa',
    'eyJaaaa-',
    'eyJaaaa.',
    '\\',
    ' ',
  ])(
    '4096 caracteres de %j cuestan menos que un recorrido cuadrático',
    (unit) => {
      // Con y sin final que obligue a llegar hasta él.
      const shapes = (length: number) => [
        fill(unit, length),
        `${fill(unit, length).slice(0, -4)}=x@h`,
      ];
      expect(
        relativeCost(
          shapes(SHORT_LENGTH),
          SHORT_LENGTH,
          MAX_SHORT_RELATIVE_COST,
        ),
      ).toBeLessThan(MAX_SHORT_RELATIVE_COST);

      // El último supera el tope: además se corta y se descarta un token.
      expect(
        relativeCost(
          [...shapes(LENGTH), fill(unit).repeat(25)],
          LENGTH,
          MAX_RELATIVE_COST,
        ),
      ).toBeLessThan(MAX_RELATIVE_COST);
    },
  );

  // El corte cae justo tras la comilla: `dropLastToken` escrita como
  // `/[^\s"'<>]*$/` reintentaría desde cada `a` (BE-01-FIX-12, L-2).
  it('descartar el token cortado cuesta menos que un recorrido cuadrático', () => {
    const message = 'a'.repeat(LENGTH - 1) + '"' + 'b'.repeat(100);
    expect(relativeCost([message], LENGTH, MAX_RELATIVE_COST)).toBeLessThan(
      MAX_RELATIVE_COST,
    );
  });

  it('la clave repetida sin separadores se sigue reconociendo', () => {
    expect(redactSecrets(`${'token'.repeat(800)}=${SECRET}`)).toBe(
      `${'token'.repeat(800)}=${REDACTED}`,
    );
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
    const { failedReason } = sanitizeError(new Error('ab '.repeat(50_000)));
    expect(failedReason).toHaveLength(MAX_FAILED_REASON_LENGTH + 1);
  });

  // BE-01-FIX-06 (LOW-2 de QA de BE-01-FIX-05).
  describe('corte de la entrada a 4096 caracteres', () => {
    const SCANNED = 4_096;
    // Al redactarse, este relleno deja el corte dentro de los 500 visibles.
    const pad = (length: number) => `password="${'x'.repeat(length - 12)}" `;
    const reasonOf = (message: string) =>
      sanitizeError(new Error(message)).failedReason;

    it('URL partida justo antes de la @', () => {
      const url = 'redis://u:CLAVE-SINTETICA';
      const message = `${pad(SCANNED - url.length)}${url}@h.example.test`;
      expect(message[SCANNED]).toBe('@');
      expect(reasonOf(message)).toBe(`password="${REDACTED}" …`);
    });

    it('URL con una contraseña más larga que el tope', () => {
      expect(reasonOf(`fallo redis://u:${'CLAVE'.repeat(2_000)}@h`)).toBe(
        'fallo …',
      );
    });

    it.each([
      ['URL Redis', 'redis://u:MARCA-MARCA-MARCA@h.example.test'],
      ['URL HTTP', 'https://u:MARCA?MARCA#MARCA@h.example.test/x'],
      ['esquema pegado', 'url_redis://u:MARCA-MARCA@h.example.test'],
      ['clave=valor', 'REDIS_PASSWORD=MARCA-MARCA-MARCA'],
      ['clave en la query', 'https://h.example.test?token=MARCA@MARCA'],
      ['valor entre comillas', 'secret: "MARCA MARCA \\" MARCA MARCA"'],
      ['JSON', '{"api_key":"MARCA MARCA MARCA","token":"MARCA"}'],
      [
        'JSON escapado',
        String.raw`{\"password\":\"MARCA MARCA \\\"MARCA\\\" MARCA\"}`,
      ],
      ['Authorization', 'Authorization: Bearer MARCA.MARCA-MARCA'],
      ['Bearer suelto', '401 Bearer MARCA.MARCA-MARCA'],
      ['JWT', 'jwt eyJMARCA.MARCA.MARCA'],
    ])('%s: ningún punto de corte deja ver una parte', (_caso, credential) => {
      for (let visible = 0; visible <= credential.length; visible += 1) {
        const reason = reasonOf(
          `${pad(SCANNED - visible)}${credential} ${'fin '.repeat(20)}`,
        );
        expect(reason).toContain(REDACTED);
        // Ni siquiera la primera letra del marcador.
        expect(reason).not.toContain('M');
      }
    });

    // Ronda 2 (QA): el valor de la clave sensible abarca dos tokens y la `@`
    // que oculta la contraseña está en el segundo.
    it.each([
      ['Bearer con espacio', 'redis://u:CLAVE?token=Bearer abc&x@h'],
      ['valor con <', 'https://u:CLAVE?token=a<b;c@h'],
    ])('valor de varios tokens dentro de una URL: %s', (_caso, url) => {
      // `visible === url.length` es el ejemplo de QA; los demás parten la URL.
      for (let visible = 1; visible <= url.length; visible += 1) {
        expect(reasonOf(`${pad(SCANNED - visible)}${url} y sigue`)).toBe(
          `password="${REDACTED}" …`,
        );
      }
    });

    it('sin separadores solo queda «…», con el nombre del error', () => {
      expect(sanitizeError(new TypeError('a'.repeat(100_000)))).toEqual({
        errorName: 'TypeError',
        failedReason: '…',
      });
    });

    it('con 4096 caracteres exactos no se descarta nada (caso negativo)', () => {
      const tail = 'final-completo';
      const message = `${pad(SCANNED - tail.length)}${tail}`;
      expect(message).toHaveLength(SCANNED);
      expect(reasonOf(message)).toBe(`password="${REDACTED}" ${tail}`);
      expect(reasonOf(`${message}!`)).toBe(`password="${REDACTED}" …`);
    });
  });

  it.each([0, 1, 2, 3])(
    'el truncado final no parte un *** (%i caracteres dentro)',
    (inside) => {
      const key = ' token=';
      const start = MAX_FAILED_REASON_LENGTH - inside;
      const prefix = `${'x'.repeat(start - key.length)}${key}`;
      const { failedReason } = sanitizeError(
        new Error(`${prefix}${SECRET} fin`),
      );
      expect(failedReason).toBe(
        inside === 3 ? `${prefix}${REDACTED}…` : `${prefix}…`,
      );
    },
  );

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'ni parte dos *** seguidos (%i caracteres dentro)',
    (inside) => {
      // `Bearer token=abcdef` se redacta como `Bearer ******`.
      const scheme = ' Bearer ';
      const start = MAX_FAILED_REASON_LENGTH - inside;
      const prefix = `${'x'.repeat(start - scheme.length)}${scheme}`;
      const { failedReason } = sanitizeError(
        new Error(`${prefix}token=abcdef fin`),
      );
      expect(failedReason).toBe(
        `${prefix}${REDACTED.repeat(Math.floor(inside / 3))}…`,
      );
    },
  );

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
