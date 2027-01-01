import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { Logger } from '@nestjs/common';
import { EmailSendError } from './email-send-error';
import { assertSendable } from './email-sender';
import {
  CodeTemplateRenderer,
  EMAIL_TEMPLATE_VERSIONS,
  isTemplateSecret,
} from './email-templates';
import type { EmailTemplateCode } from './email-templates';
import type {
  EmailTemplateRequest,
  RenderedEmail,
} from './email-template-renderer';

const HOST = 'https://app.example.invalid';
const NAME = 'firstName';

/** Valores válidos y fijos: el snapshot depende de ellos. */
const CASES: Readonly<
  Record<EmailTemplateCode, Pick<EmailTemplateRequest, 'variables' | 'secrets'>>
> = {
  otp: { variables: { firstName: 'Ana' }, secrets: { otp: '012345' } },
  invitation: {
    variables: { firstName: 'Ana', companyName: 'Café & Cía' },
    secrets: { invitationUrl: `${HOST}/invitacion?a=1&t=ejemplo` },
  },
  welcome: {
    variables: {
      firstName: 'Ana',
      companyName: 'Café & Cía',
      loginUrl: `${HOST}/login`,
    },
    secrets: {},
  },
  'password-recovery': {
    variables: { firstName: 'Ana' },
    secrets: { resetUrl: `${HOST}/recuperar?a=1&t=ejemplo` },
  },
};
const CODES = Object.keys(CASES) as EmailTemplateCode[];

/** Lo que un cliente de correo puede convertir en enlace (L-2). */
const ADDRESSES = [
  'Entra en https://malo.invalid/x',
  'http://10.0.0.1',
  '//malo',
  'www.malo.invalid',
  'Premio en malo.com',
  'MALO.COM.MX/x',
  'soporte@malo.com',
  'malo.xn--p1ai',
  'пример.рф',
  '例え.テスト',
  // Otros puntos y barras, y caracteres invisibles en medio.
  'malo．com',
  'malo。com',
  'malo｡com',
  'malo․com',
  '／／malo',
  'malo\u200b.\u2060com',
  'malo.c\u00adom',
  // IPv4 y dominios con emoji (L-1 de BE-07-004).
  '192.168.1.1/login',
  'Entra en 10.0.0.1',
  '１９２．168。1｡1',
  '192.\u200b168.1.1',
  '💩.la',
  '❤️.ws/x',
  '👍🏽.la',
  '🇲🇽.la',
];

/** Se ven como un nombre vacío (L-4). */
const BLANKS = [
  '',
  '   ',
  '\u200b',
  '\u2060\u200d',
  '\u3164',
  '\u115f\u1160',
  '\uffa0',
  ' \u00ad\ufeff ',
  '...',
  '💩',
];

/** Marcas que cambian la dirección del texto (L-3 y L-4). */
const DIRECTION_MARKS = [
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066,
  0x2067, 0x2068, 0x2069,
].map((code) => String.fromCodePoint(code));

const renderer = new CodeTemplateRenderer();

/** `overrides` sustituye valores; `undefined` quita el campo. */
function build(
  template: EmailTemplateCode,
  overrides: {
    variables?: Record<string, unknown>;
    secrets?: Record<string, unknown>;
  } = {},
): EmailTemplateRequest {
  const merge = (base: object, extra: object = {}) =>
    Object.fromEntries(
      Object.entries({ ...base, ...extra }).filter(([, v]) => v !== undefined),
    ) as Record<string, string>;
  return {
    template,
    templateVersion: EMAIL_TEMPLATE_VERSIONS[template],
    variables: merge(CASES[template].variables, overrides.variables),
    secrets: merge(CASES[template].secrets, overrides.secrets),
  };
}

function render(...args: Parameters<typeof build>): RenderedEmail {
  return renderer.render(build(...args));
}

function failure(request: EmailTemplateRequest): EmailSendError {
  try {
    renderer.render(request);
  } catch (error) {
    expect(error).toBeInstanceOf(EmailSendError);
    return error as EmailSendError;
  }
  throw new Error('no lanzó');
}

/** Cada valor declarado: plantilla, grupo y nombre. */
const FIELDS = CODES.flatMap((code) =>
  (['variables', 'secrets'] as const).flatMap((group) =>
    Object.keys(CASES[code][group]).map((field) => ({ code, group, field })),
  ),
);
const NAMES = FIELDS.filter(({ field }) => /Name$/.test(field));
const LINKS = FIELDS.filter(({ field }) => /Url$/.test(field));

describe('CodeTemplateRenderer', () => {
  describe('render', () => {
    // La v1 no cambia: un cambio de contenido es otra versión.
    it.each(CODES)('%s v1: asunto, HTML y texto', (code) => {
      expect(EMAIL_TEMPLATE_VERSIONS[code]).toBe(1);
      const { subject, html, text } = render(code);
      expect(`${subject}\n---\n${html}---\n${text}`).toMatchSnapshot();
    });

    it.each(CODES)('%s: es puro y no modifica la petición', (code) => {
      const request = build(code);
      const before = structuredClone(request);
      expect(renderer.render(request)).toEqual(renderer.render(request));
      expect(request).toEqual(before);
    });

    it.each(CODES)('%s: se puede enviar', (code) => {
      expect(() =>
        assertSendable({
          ...render(code),
          to: 'a@example.invalid',
          idempotencyKey: 'k',
        }),
      ).not.toThrow();
    });

    it.each(CODES)('%s: sin recursos externos', (code) => {
      const { html, text } = render(code);
      const { variables, secrets } = CASES[code];
      const link = Object.values({ ...variables, ...secrets }).find((value) =>
        value.startsWith('https:'),
      );
      expect(html).not.toMatch(
        /<(img|link|script|iframe|style|form)\b|\ssrc=|url\(|@import/i,
      );
      expect(html.match(/href=/g) ?? []).toHaveLength(link ? 1 : 0);
      const plain = html.replaceAll('&amp;', '&');
      for (const body of [plain, text]) {
        const rest = link ? body.replaceAll(link, '') : body;
        expect(rest).not.toMatch(/https?:|\/\//);
      }
    });

    it.each(['otp', 'invitation', 'password-recovery'] as const)(
      '%s: el secreto va en el cuerpo, no en el asunto',
      (code) => {
        const [secret] = Object.values(CASES[code].secrets);
        const { subject, html, text } = render(code);
        expect(text).toContain(secret);
        expect(html).toContain(secret.replaceAll('&', '&amp;'));
        expect(subject).not.toContain(secret);
      },
    );
  });

  describe('plantilla no disponible', () => {
    it.each([
      ['otra', 1],
      ['otp', 2],
      ['otp', 0],
      ['__proto__', 1],
      ['constructor', 1],
    ])('%s v%i', (template, templateVersion) => {
      const error = failure({ ...build('otp'), template, templateVersion });
      expect(error.code).toBe('template_unavailable');
      expect(error.retryable).toBe(false);
    });
  });

  describe('escape', () => {
    const PAYLOADS = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '"><a href="/malo">x</a>',
      `' onmouseover='alert(1)`,
      '" onmouseover="alert(1)',
      '</p></body></html>',
      '&lt;b&gt; &amp;',
    ];
    const escaped = (text: string) =>
      text
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    const tags = (html: string) => html.match(/<[^>]*>/g);

    it.each(
      NAMES.flatMap((field) =>
        PAYLOADS.map((payload) => ({ ...field, payload })),
      ),
    )(
      '$code $field: $payload queda como texto',
      ({ code, group, field, payload }) => {
        const { html, text } = render(code, { [group]: { [field]: payload } });
        expect(html).toContain(escaped(payload));
        // Las mismas etiquetas y atributos que sin la carga.
        expect(tags(html)).toEqual(tags(render(code).html));
        // En el texto va tal cual.
        expect(text).toContain(payload);
      },
    );

    it.each(LINKS.filter(({ group }) => group === 'secrets'))(
      '$code $field: el & del enlace se escapa en href y el texto lo conserva',
      ({ code, group, field }) => {
        const url = `${HOST}/x?a=1&lt=2&amp;b=3`;
        const { html, text } = render(code, { [group]: { [field]: url } });
        expect(html).toContain(`href="${escaped(url)}"`);
        expect(text).toContain(`\n${url}\n`);
      },
    );
  });

  describe('enlaces', () => {
    const BAD_URLS: [string, unknown][] = [
      ['http', 'http://app.example.invalid/x'],
      ['javascript:', 'javascript:alert(1)'],
      ['javascript: con //', 'javascript://app.example.invalid/%0aalert(1)'],
      ['javascript: tras un espacio', ' javascript:alert(1)'],
      ['data:', 'data:text/html,x'],
      ['relativa', '/x'],
      ['sin esquema', '//app.example.invalid/x'],
      ['https sin //', 'https:app.example.invalid/x'],
      ['sin host', 'https://'],
      ['puerto no válido', 'https://app.example.invalid:99999/x'],
      ['con credenciales', 'https://u:p@app.example.invalid/x'],
      ['solo usuario', 'https://app.example.invalid@malo.invalid/x'],
      ['solo contraseña', 'https://:p@malo.invalid/x'],
      ['comilla doble', `${HOST}/"onclick="alert(1)`],
      ['comilla simple', `${HOST}/'x`],
      ['etiqueta', `${HOST}/<script>`],
      ['barra invertida', 'https://malo.invalid\\@app.example.invalid/x'],
      ['espacio', `${HOST}/a b`],
      ['salto de línea', `${HOST}/x\n`],
      ['tabulador', 'https://app.example\t.invalid/x'],
      ['no ASCII', 'https://аpp.example.invalid/x'],
      ['larga', `${HOST}/${'x'.repeat(1_000)}`],
      ['vacía', ''],
      ['no textual', 1],
    ];

    it.each(
      LINKS.flatMap((field) =>
        BAD_URLS.map(([kind, url]) => ({ ...field, kind, url })),
      ),
    )('$code $field rechaza: $kind', ({ code, group, field, url }) => {
      const error = failure(build(code, { [group]: { [field]: url } }));
      expect(error.code).toBe('invalid_job');
      expect(error.message).toContain(`${field} no es válido`);
      if (typeof url === 'string' && url.length > 5) {
        expect(inspect(error)).not.toContain(url);
      }
    });

    it('acepta un enlace de 1000 caracteres', () => {
      const resetUrl = `${HOST}/`.padEnd(1_000, 'x');
      expect(
        render('password-recovery', { secrets: { resetUrl } }).text,
      ).toContain(resetUrl);
    });

    it.each(['?t=abc', '#abc', ';t=abc', '/t=abc'])(
      'un enlace de variables no admite %s, donde iría un token',
      (suffix) => {
        const error = failure(
          build('welcome', { variables: { loginUrl: `${HOST}/x${suffix}` } }),
        );
        expect(error.message).toContain('loginUrl no es válido');
      },
    );
  });

  describe('valores', () => {
    it.each(FIELDS)(
      '$code sin $field: error que lo nombra',
      ({ code, group, field }) => {
        const error = failure(build(code, { [group]: { [field]: undefined } }));
        expect(error).toMatchObject({ code: 'invalid_job', kind: 'permanent' });
        expect(error.message).toContain(`(falta ${field} en ${group})`);
      },
    );

    it.each(
      CODES.flatMap((code) =>
        (['variables', 'secrets'] as const).map((group) => ({ code, group })),
      ),
    )(
      '$code con uno de más en $group: error sin su nombre ni su valor',
      ({ code, group }) => {
        const error = failure(
          build(code, { [group]: { sobrante: 'privado' } }),
        );
        expect(error.code).toBe('invalid_job');
        expect(error.message).toContain(`(sobra un valor en ${group})`);
        expect(inspect(error)).not.toMatch(/sobrante|privado/);
      },
    );

    it.each(FIELDS.filter(({ group }) => group === 'secrets'))(
      '$code: $field en variables se rechaza, aunque falte o esté en secrets',
      ({ code, field }) => {
        const value = CASES[code].secrets[field];
        expect(isTemplateSecret(field)).toBe(true);
        for (const secrets of [{ [field]: undefined }, {}]) {
          const error = failure(
            build(code, { variables: { [field]: value }, secrets }),
          );
          expect(error.message).toContain('(sobra un valor en variables)');
          expect(inspect(error)).not.toContain(value);
        }
      },
    );

    it('ninguna variable normal se llama como un secreto', () => {
      for (const { group, field } of FIELDS) {
        expect(isTemplateSecret(field)).toBe(group === 'secrets');
      }
    });

    it.each(
      (['variables', 'secrets'] as const).flatMap((group) =>
        ['toString', 'constructor', 'hasOwnProperty'].map((extra) => ({
          group,
          extra,
        })),
      ),
    )('un sobrante llamado $extra en $group se rechaza', ({ group, extra }) => {
      const error = failure(build('otp', { [group]: { [extra]: 'x' } }));
      expect(error.message).toContain(`(sobra un valor en ${group})`);
    });

    it('un nombre heredado no cuenta como presente', () => {
      const request = build('otp', { variables: { [NAME]: undefined } });
      const variables = Object.create({ [NAME]: 'Ana' }) as Record<
        string,
        string
      >;
      expect(failure({ ...request, variables }).message).toContain(
        `falta ${NAME}`,
      );
    });

    it.each(
      NAMES.flatMap((field) =>
        [
          ['salto de línea', 'Ana\nBcc: x@example.invalid'],
          ['retorno de carro', 'Ana\rx'],
          ['separador de línea', 'Ana\u2028x'],
          ['separador de párrafo', 'Ana\u2029x'],
          ['nulo', 'Ana\0x'],
          ...DIRECTION_MARKS.map((mark) => [
            `U+${mark.codePointAt(0)!.toString(16).padStart(4, '0')}`,
            `Ana${mark}x`,
          ]),
          ['sustituto suelto', 'Ana\ud800x'],
          ...BLANKS.map((blank) => [
            `sin texto visible ${JSON.stringify(blank)}`,
            blank,
          ]),
          ['largo', 'x'.repeat(121)],
          ...ADDRESSES.map((address) => ['dirección', address]),
          ['no textual', 1],
        ].map(([kind, value]) => ({ ...field, kind, value })),
      ),
    )('$code $field rechaza: $kind', ({ code, group, field, value }) => {
      const error = failure(build(code, { [group]: { [field]: value } }));
      expect(error.code).toBe('invalid_job');
      expect(error.message).toContain(`${field} no es válido`);
      expect(inspect(error)).not.toContain('Bcc');
    });

    it.each([
      'José Ángel Ñandú',
      "O'Brien",
      '李小龍',
      'x'.repeat(120),
      // Puntos y barras que no forman una dirección.
      'Ma. Fernanda',
      'J.R.R. Tolkien',
      'Acero, S.A. de C.V.',
      'Grupo 3.5',
      'Versión 1.2.3',
      'Norma 1.2.3-4',
      'Café ☕ Ana',
      '24/7',
      // ZWNJ dentro de un nombre persa: invisible, pero no está solo.
      'علی\u200cرضا',
      'Altas/Bajas',
      'Continuará...sí',
    ])('acepta el nombre %s', (firstName) => {
      const { text } = render('otp', { variables: { firstName } });
      expect(text).toContain(`Hola, ${firstName}:`);
    });

    it.each(['123', '1'.repeat(17), '12 34', '12-34', '1234\n', '', 123456])(
      'rechaza el OTP %j sin mostrarlo',
      (otp) => {
        const error = failure(build('otp', { secrets: { otp } }));
        expect(error.message).toMatch(/\(otp no es válido en secrets\)$/);
      },
    );

    it.each(['1234', 'aB3'.padEnd(16, '9')])('acepta el OTP %s', (otp) => {
      expect(render('otp', { secrets: { otp } }).text).toContain(otp);
    });
  });

  it('ni al generar ni al fallar escribe logs', () => {
    const spies = [
      ...(['log', 'warn', 'error', 'debug', 'verbose'] as const).flatMap(
        (level) => [
          jest.spyOn(Logger, level).mockImplementation(),
          jest.spyOn(Logger.prototype, level).mockImplementation(),
        ],
      ),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        jest.spyOn(console, level).mockImplementation(),
      ),
      jest.spyOn(process.stdout, 'write').mockReturnValue(true),
      jest.spyOn(process.stderr, 'write').mockReturnValue(true),
    ];
    let calls: number;
    try {
      const otp = randomBytes(8).toString('hex');
      for (const code of CODES) render(code);
      render('otp', { secrets: { otp } });
      failure(build('otp', { secrets: { otp: `${otp}!` } }));
      calls = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    } finally {
      jest.restoreAllMocks();
    }
    expect(calls).toBe(0);
  });
});
