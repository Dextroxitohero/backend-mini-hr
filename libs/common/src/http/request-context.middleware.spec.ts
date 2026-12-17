import { EventEmitter } from 'node:events';
import type { NextFunction, Request, Response } from 'express';
import { RequestContext } from './request-context';
import { requestContextMiddleware } from './request-context.middleware';

function fakeHttp(headers: Record<string, string> = {}) {
  const req = {
    headers: { ...headers },
    method: 'POST',
    path: '/api/v1/x',
    originalUrl: '/api/v1/x?token=secreto',
  };
  const responseHeaders: Record<string, string> = {};
  const res = Object.assign(new EventEmitter(), {
    statusCode: 201,
    headers: responseHeaders,
    setHeader(name: string, value: string) {
      responseHeaders[name] = value;
    },
  });
  return { req, res };
}

describe('requestContextMiddleware', () => {
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
  let clock = 0;
  const middleware = requestContextMiddleware(logger, () => clock);

  beforeEach(() => {
    logger.log.mockClear();
    clock = 100;
  });

  function run(headers?: Record<string, string>) {
    const { req, res } = fakeHttp(headers);
    let inside: string | undefined;
    const next: NextFunction = () => {
      inside = RequestContext.requestId();
    };
    middleware(req as unknown as Request, res as unknown as Response, next);
    return { req, res, inside };
  }

  it('propaga un id válido a la respuesta, a la petición y al contexto', () => {
    const { req, res, inside } = run({ 'x-request-id': 'cliente-123' });
    expect(res.headers['X-Request-Id']).toBe('cliente-123');
    expect(req.headers['x-request-id']).toBe('cliente-123');
    expect(inside).toBe('cliente-123');
  });

  it('reemplaza un id inválido en respuesta y petición', () => {
    const { req, res, inside } = run({
      'x-request-id': 'inválido con espacios',
    });
    expect(res.headers['X-Request-Id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(req.headers['x-request-id']).toBe(res.headers['X-Request-Id']);
    expect(inside).toBe(res.headers['X-Request-Id']);
  });

  it('registra el acceso al terminar, sin query string', () => {
    const { res } = run({ 'x-request-id': 'id-1' });
    clock = 112.34;
    res.emit('finish');

    expect(logger.log).toHaveBeenCalledWith(
      {
        msg: 'request completed',
        method: 'POST',
        path: '/api/v1/x',
        status: 201,
        durationMs: 12.3,
      },
      'Http',
    );
    expect(JSON.stringify(logger.log.mock.calls)).not.toContain('secreto');
  });
});
