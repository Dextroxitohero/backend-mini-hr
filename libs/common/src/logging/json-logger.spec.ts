import { RequestContext } from '../http/request-context';
import { JsonLogger, logLevelsFor } from './json-logger';
import type { LogLevel } from './json-logger';
import { MAX_LINE_BYTES } from './redact';

function setup(levels?: LogLevel[]) {
  const lines: { line: string; level: LogLevel }[] = [];
  const logger = new JsonLogger({
    service: 'gateway',
    levels,
    write: (line, level) => lines.push({ line, level }),
    now: () => new Date(Date.UTC(2026, 11, 17, 7, 0, 0)),
  });
  const parsed = () =>
    lines.map((l) => JSON.parse(l.line) as Record<string, unknown>);
  return { logger, lines, parsed };
}

describe('JsonLogger', () => {
  it('escribe una línea JSON con time UTC, level, service, context y msg', () => {
    const { logger, parsed } = setup();
    logger.log('arrancó', 'NestFactory');
    expect(parsed()).toEqual([
      {
        time: '2026-12-17T07:00:00.000Z',
        level: 'info',
        service: 'gateway',
        context: 'NestFactory',
        msg: 'arrancó',
      },
    ]);
  });

  it('incluye el requestId de la petición en curso', () => {
    const { logger, parsed } = setup();
    RequestContext.run({ requestId: 'req-1' }, () => logger.warn('ojo'));
    logger.warn('fuera');
    expect(parsed().map((e) => e.requestId)).toEqual(['req-1', undefined]);
  });

  it('error() con stack undefined explícito (Logger de Nest) no añade extra', () => {
    const { logger, parsed } = setup();
    logger.error({ msg: 'falló' }, undefined, 'Proc');
    expect(parsed()[0]).toEqual(
      expect.not.objectContaining({ extra: expect.anything() as unknown }),
    );
    expect(parsed()[0].context).toBe('Proc');
  });

  it('incluye tenantId solo cuando el contexto lo define (null incluido)', () => {
    const { logger, parsed } = setup();
    RequestContext.run({ requestId: 'r-1' }, () => logger.log('http'));
    RequestContext.run({ requestId: 'r-2', tenantId: null }, () =>
      logger.log('job sin tenant'),
    );
    RequestContext.run({ requestId: 'r-3', tenantId: 't-9' }, () =>
      logger.log('job con tenant'),
    );
    const entries = parsed();
    expect('tenantId' in entries[0]).toBe(false);
    expect(entries[1].tenantId).toBeNull();
    expect(entries[2].tenantId).toBe('t-9');
    expect(RequestContext.tenantId()).toBeUndefined();
  });

  it('fusiona objetos y redacta claves sensibles', () => {
    const { logger, parsed } = setup();
    logger.log({ msg: 'login', email: 'a@b.test', password: 'p4ss' }, 'Auth');
    expect(parsed()[0]).toMatchObject({
      msg: 'login',
      email: 'a@b.test',
      password: '[REDACTED]',
      context: 'Auth',
    });
  });

  it('error(): separa stack y contexto según la convención de Nest', () => {
    const { logger, parsed, lines } = setup();
    logger.error('falló', 'Error: falló\n    at x', 'ExceptionsHandler');
    expect(parsed()[0]).toMatchObject({
      level: 'error',
      msg: 'falló',
      stack: 'Error: falló\n    at x',
      context: 'ExceptionsHandler',
    });
    expect(lines[0].level).toBe('error');
  });

  it('registra un Error con su nombre y mensaje', () => {
    const { logger, parsed } = setup();
    logger.error(new TypeError('tipo'));
    expect(parsed()[0]).toMatchObject({
      msg: 'tipo',
      err: { name: 'TypeError', message: 'tipo' },
    });
  });

  it('filtra por nivel y permite cambiarlo', () => {
    const { logger, parsed } = setup(['error']);
    logger.log('no');
    logger.debug('no');
    logger.error('sí');
    logger.setLogLevels(['debug']);
    logger.debug('también');
    expect(parsed().map((e) => e.msg)).toEqual(['sí', 'también']);
  });

  it('staging y producción no emiten debug/verbose', () => {
    expect(logLevelsFor('production')).not.toContain('debug');
    expect(logLevelsFor('staging')).not.toContain('verbose');
    expect(logLevelsFor('development')).toContain('debug');
  });

  it('verbose y fatal usan los niveles trace y fatal', () => {
    const { logger, lines, parsed } = setup(
      logLevelsFor('development').concat('fatal'),
    );
    logger.verbose('detalle');
    logger.fatal('caída', 'Main');
    expect(parsed().map((e) => [e.level, e.msg])).toEqual([
      ['trace', 'detalle'],
      ['fatal', 'caída'],
    ]);
    expect(lines.map((l) => l.level)).toEqual(['verbose', 'fatal']);
  });

  it('un objeto no serializable produce una línea de reemplazo, sin lanzar', () => {
    const { logger, parsed } = setup();
    expect(() =>
      logger.log({
        toJSON: () => {
          throw new Error('no serializable');
        },
      }),
    ).not.toThrow();
    expect(parsed()).toEqual([
      {
        time: '2026-12-17T07:00:00.000Z',
        level: 'info',
        service: 'gateway',
        msg: '[log no serializable]',
      },
    ]);
  });

  it('por defecto escribe en stdout, y error/fatal en stderr', () => {
    const out = jest.spyOn(process.stdout, 'write').mockReturnValue(true);
    const err = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const logger = new JsonLogger({ service: 'api' });
      logger.log('hola');
      logger.error('mal');
      logger.fatal('peor');
      expect(out).toHaveBeenCalledTimes(1);
      expect(out.mock.calls[0][0]).toMatch(/"msg":"hola"\}\n$/);
      expect(err).toHaveBeenCalledTimes(2);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });

  describe('sin credenciales en ningún texto', () => {
    const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzaW50In0.c2ludGV0aWNv';

    it('mensaje, stack, contexto y extra', () => {
      const { logger, parsed } = setup();
      logger.error(
        `falló con Bearer abc123 (${JWT})`,
        `Error: ${JWT}\n    at x`,
        { note: JWT },
        `Ctx ${JWT}`,
      );
      expect(parsed()[0]).toMatchObject({
        msg: 'falló con Bearer [REDACTED] ([REDACTED])',
        stack: 'Error: [REDACTED]\n    at x',
        extra: [{ note: '[REDACTED]' }],
        context: 'Ctx [REDACTED]',
      });
    });

    it('msg y err de un Error, con su cause', () => {
      const { logger, parsed } = setup();
      logger.error(
        new Error(`uno ${JWT}`, { cause: new Error('dos Bearer abc123') }),
      );
      expect(parsed()[0]).toMatchObject({
        msg: 'uno [REDACTED]',
        err: {
          message: 'uno [REDACTED]',
          cause: { message: 'dos Bearer [REDACTED]' },
        },
      });
      expect(JSON.stringify(parsed())).not.toMatch(/eyJ|abc123/);
    });

    it('requestId del contexto', () => {
      const { logger, parsed } = setup();
      RequestContext.run({ requestId: JWT }, () => logger.log('x'));
      expect(parsed()[0].requestId).toBe('[REDACTED]');
    });

    it('tenantId del contexto', () => {
      const { logger, parsed } = setup();
      RequestContext.run({ requestId: 'r-1', tenantId: JWT }, () =>
        logger.log('x'),
      );
      expect(parsed()[0].tenantId).toBe('[REDACTED]');
    });
  });

  it('acota la longitud del mensaje', () => {
    const { logger, parsed } = setup();
    logger.log('a'.repeat(10_000));
    expect(parsed()[0].msg).toMatch(/^a{8192}…\[truncado: 1808 caracteres\]$/);
  });

  it('un objeto que se reduce a texto va en msg', () => {
    const { logger, parsed } = setup();
    logger.log(new Date(Date.UTC(2026, 0, 1)));
    logger.log(Buffer.from('abc'));
    logger.log(null);
    expect(parsed().map((e) => e.msg)).toEqual([
      '2026-01-01T00:00:00.000Z',
      '[Binary: 3 bytes]',
      'null',
    ]);
  });

  it('un getter que lanza no tumba al que registra', () => {
    const { logger, parsed } = setup();
    logger.log({
      get x(): string {
        throw new Error('no');
      },
    });
    expect(parsed()[0].msg).toBe('[log no serializable]');
  });

  it('un objeto registrado no sustituye los campos propios de la línea', () => {
    const { logger, parsed } = setup();
    const fake = {
      time: 't',
      level: 'l',
      service: 's',
      context: 'c',
      requestId: 'r',
      tenantId: 'x',
      stack: 'k',
      extra: 'e',
      n: 1,
    };
    RequestContext.run({ requestId: 'r-1', tenantId: null }, () =>
      logger.error(fake, 'Error: x', { a: 1 }, 'Ctx'),
    );
    expect(parsed()[0]).toEqual({
      time: '2026-12-17T07:00:00.000Z',
      level: 'error',
      service: 'gateway',
      context: 'Ctx',
      requestId: 'r-1',
      tenantId: null,
      stack: 'Error: x',
      extra: [{ a: 1 }],
      _time: 't',
      _level: 'l',
      _service: 's',
      _context: 'c',
      _requestId: 'r',
      _tenantId: 'x',
      _stack: 'k',
      _extra: 'e',
      n: 1,
    });
  });

  it('un campo que choca busca un nombre libre y no pierde ningún valor', () => {
    const { logger, parsed } = setup();
    logger.log({ level: 'A', _level: 'B', ___level: 'C', service: 's' });
    expect(parsed()[0]).toMatchObject({
      level: 'info',
      __level: 'A',
      _level: 'B',
      ___level: 'C',
      service: 'gateway',
      _service: 's',
    });
  });

  it('un campo que la línea no lleva conserva su nombre', () => {
    const { logger, parsed } = setup();
    logger.log({ requestId: 'r', tenantId: 't' });
    expect(parsed()[0]).toMatchObject({ requestId: 'r', tenantId: 't' });
  });

  describe('tamaño total de la línea', () => {
    const square = (text: string) =>
      Array.from({ length: 100 }, () =>
        Object.fromEntries(
          Array.from({ length: 100 }, (_, i) => [`k${i}`, text]),
        ),
      );

    it.each([
      ['textos de 8 KiB', 'a'.repeat(8_192)],
      ['caracteres de varios bytes', 'ñ€'.repeat(1_000)],
      ['caracteres que JSON escapa', '\u0001"'.repeat(1_000)],
      ['textos cortos', 'abcdefgh'],
    ])('no pasa de 256 KiB: %s', (_name, text) => {
      const { logger, lines, parsed } = setup();
      const big = square(text);
      logger.error({ big, other: big }, 'Error: pila', big, 'Ctx');
      const bytes = Buffer.byteLength(lines[0].line);
      expect(bytes).toBeLessThanOrEqual(MAX_LINE_BYTES);
      expect(bytes).toBeGreaterThan(MAX_LINE_BYTES * 0.75);
      expect(lines[0].line).toMatch(/\[truncado/);
      expect(parsed()[0]).toMatchObject({
        level: 'error',
        context: 'Ctx',
        stack: 'Error: pila',
      });
    });

    // Cada carácter ocupa 6 bytes en JSON: un texto de 8 KiB son unos 48 KiB.
    const heavy = '\u0001'.repeat(8_192);
    it.each<[string, string | undefined, string]>([
      ['el stack', heavy, 'Ctx'],
      ['el contexto', undefined, heavy],
    ])('%s consume del mismo presupuesto', (_name, stack, context) => {
      const { logger, lines, parsed } = setup();
      logger.error({ list: Array(10).fill(heavy) }, stack, context);
      expect(Buffer.byteLength(lines[0].line)).toBeLessThanOrEqual(
        MAX_LINE_BYTES,
      );
      // De los 5 textos que caben en la línea, uno es el stack o el contexto.
      const { list } = parsed()[0] as { list: string[] };
      expect(list.filter((item) => item === heavy)).toHaveLength(4);
    });

    it('una línea que cabe no lleva marca', () => {
      const { logger, lines } = setup();
      logger.log({ list: Array.from({ length: 25 }, () => 'a'.repeat(8_192)) });
      expect(lines[0].line).not.toContain('truncado');
    });
  });
});
