import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { DateTimePolicyError } from '../datetime';
import { AppException } from './app-exception';
import { HttpErrorFilter } from './http-error.filter';
import { RequestContext } from './request-context';

function fakeHost(opts: { headersSent?: boolean; type?: string } = {}) {
  const response = {
    headersSent: opts.headersSent ?? false,
    headers: {} as Record<string, string>,
    statusCode: 0,
    body: undefined as unknown,
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
  const request = {
    method: 'GET',
    path: '/api/v1/cosas',
    headers: { 'x-request-id': 'desde-cabecera' },
  };
  const host = {
    getType: () => opts.type ?? 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  return { host, response };
}

describe('HttpErrorFilter', () => {
  const logger = {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  };
  const filter = new HttpErrorFilter(logger);

  beforeEach(() => jest.clearAllMocks());

  function handle(exception: unknown, requestId = 'req-1') {
    const { host, response } = fakeHost();
    RequestContext.run({ requestId }, () => filter.catch(exception, host));
    return response;
  }

  it('AppException: código, mensaje, details, Retry-After y requestId', () => {
    const res = handle(
      new AppException('RATE_LIMITED', {
        retryAfterSeconds: 30,
        details: [{ limit: 100 }],
      }),
    );
    expect(res.statusCode).toBe(429);
    expect(res.headers).toEqual({
      'X-Request-Id': 'req-1',
      'Retry-After': '30',
    });
    expect(res.body).toEqual({
      error: {
        code: 'RATE_LIMITED',
        message: 'Demasiadas solicitudes. Intenta más tarde.',
        details: [{ limit: 100 }],
        requestId: 'req-1',
      },
    });
  });

  it('excepciones de Nest: código por estado y mensaje del catálogo, no el original', () => {
    const res = handle(new NotFoundException('Cannot GET /api/v1/interno'));
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'El recurso no existe.',
        requestId: 'req-1',
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('interno');
  });

  it.each([
    [new BadRequestException(), 400, 'BAD_REQUEST'],
    [new ForbiddenException(), 403, 'FORBIDDEN'],
    [
      Object.assign(new SyntaxError('Unexpected token'), {
        status: 400,
        type: 'entity.parse.failed',
      }),
      400,
      'BAD_REQUEST',
    ],
    [
      Object.assign(new Error('request entity too large'), { status: 413 }),
      413,
      'PAYLOAD_TOO_LARGE',
    ],
  ])('%p -> %i %s', (exception, status, code) => {
    const res = handle(exception);
    expect(res.statusCode).toBe(status);
    expect((res.body as { error: { code: string } }).error.code).toBe(code);
  });

  it('DateTimePolicyError -> 400 VALIDATION_FAILED con issue', () => {
    const res = handle(new DateTimePolicyError('INVALID_INSTANT', 'x'));
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        details: [{ issue: 'invalid_instant' }],
      },
    });
  });

  it('error no controlado: 500 genérico al cliente y causa en el log', () => {
    const cause = new Error('connect ECONNREFUSED 10.0.0.5:5432 password=xyz');
    const res = handle(cause);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Ocurrió un error inesperado.',
        requestId: 'req-1',
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|5432|xyz/);
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ status: 500, err: cause }),
      'HttpErrorFilter',
    );
  });

  it('un error 5xx con status propio no expone su mensaje', () => {
    const res = handle(
      Object.assign(new Error('detalle interno'), { status: 503 }),
    );
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('detalle interno');
  });

  it('los 4xx se registran solo en debug', () => {
    handle(new NotFoundException());
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(1);
  });

  it('sin contexto usa el X-Request-Id válido de la cabecera', () => {
    const { host, response } = fakeHost();
    filter.catch(new NotFoundException(), host);
    expect(response.headers['X-Request-Id']).toBe('desde-cabecera');
  });

  it('no escribe si la respuesta ya se envió', () => {
    const { host, response } = fakeHost({ headersSent: true });
    filter.catch(new Error('tarde'), host);
    expect(response.statusCode).toBe(0);
    expect(logger.error).toHaveBeenCalled();
  });

  it('relanza en contextos que no son HTTP', () => {
    const { host } = fakeHost({ type: 'rpc' });
    const error = new Error('rpc');
    expect(() => filter.catch(error, host)).toThrow(error);
  });
});
