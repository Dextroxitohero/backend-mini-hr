import { RequestContext } from '../http/request-context';
import { JsonLogger, logLevelsFor } from './json-logger';
import type { LogLevel } from './json-logger';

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
});
