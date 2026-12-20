import { EventEmitter } from 'node:events';
import {
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import { HttpErrorFilter } from './http-error.filter';
import { requestContextMiddleware } from './request-context.middleware';

/**
 * Filtro de errores y middleware de request-context resueltos desde un
 * módulo de `@nestjs/testing` (logger falso por DI, sin red ni servicios).
 * Se encadenan como en `main.ts`: middleware → handler que lanza → filtro.
 */
const LOGGER = Symbol('LOGGER');

function fakeHttp(headers: Record<string, string> = {}) {
  const req = { method: 'GET', path: '/api/v1/cosas', headers: { ...headers } };
  const sent: {
    headers: Record<string, string>;
    status?: number;
    body?: unknown;
  } = { headers: {} };
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    statusCode: 200,
    setHeader(name: string, value: string) {
      sent.headers[name] = value;
    },
    status(code: number) {
      sent.status = code;
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  });
  return { req, res, sent };
}

describe('Pipeline HTTP con @nestjs/testing (middleware + HttpErrorFilter)', () => {
  let moduleRef: TestingModule;
  let filter: HttpErrorFilter;
  let middleware: ReturnType<typeof requestContextMiddleware>;
  const logger = {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      providers: [
        { provide: LOGGER, useValue: logger },
        {
          provide: HttpErrorFilter,
          useFactory: (l: LoggerService) => new HttpErrorFilter(l),
          inject: [LOGGER],
        },
        {
          provide: requestContextMiddleware,
          useFactory: (l: LoggerService) => requestContextMiddleware(l),
          inject: [LOGGER],
        },
      ],
    }).compile();
    filter = moduleRef.get(HttpErrorFilter);
    middleware = moduleRef.get(requestContextMiddleware);
  });

  afterAll(() => moduleRef.close());
  beforeEach(() => jest.clearAllMocks());

  /** Ejecuta el middleware; el "handler" lanza y el filtro responde. */
  function request(thrown: unknown, headers?: Record<string, string>) {
    const { req, res, sent } = fakeHttp(headers);
    const next: NextFunction = () => {
      try {
        throw thrown;
      } catch (exception) {
        filter.catch(exception, new ExecutionContextHost([req, res]));
      }
    };
    middleware(req as unknown as Request, res as unknown as Response, next);
    res.emit('finish');
    return sent;
  }

  it('resuelve filtro y middleware desde el contenedor de Nest', () => {
    expect(filter).toBeInstanceOf(HttpErrorFilter);
    expect(typeof middleware).toBe('function');
  });

  it('error de dominio conocido: el requestId del middleware llega al cuerpo y a la cabecera', () => {
    const sent = request(new NotFoundException(), { 'x-request-id': 'cli-42' });
    expect(sent.status).toBe(404);
    expect(sent.headers['X-Request-Id']).toBe('cli-42');
    expect(sent.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'El recurso no existe.',
        requestId: 'cli-42',
      },
    });
  });

  describe('caso negativo: excepción desconocida → 500 INTERNAL_ERROR sin filtrar nada', () => {
    const secret =
      'SELECT * FROM users -- password=hunter2 at db.internal:5432';
    const withStack = Object.assign(new Error(secret), {
      stack: `Error: ${secret}\n    at Repo.find (/srv/app/dist/repo.js:10:5)`,
      code: 'ECONNREFUSED',
    });

    it.each<[string, unknown]>([
      ['Error con stack y code', withStack],
      [
        'TypeError',
        new TypeError(`Cannot read properties of undefined (${secret})`),
      ],
      ['string lanzado', secret],
      ['objeto plano con stack', { message: secret, stack: secret }],
      ['null', null],
      ['undefined', undefined],
      [
        'InternalServerErrorException con mensaje',
        new InternalServerErrorException(secret),
      ],
    ])('%s', (_label, thrown) => {
      const sent = request(thrown, { 'x-request-id': 'req-500' });

      expect(sent.status).toBe(500);
      // Envelope exacto: solo code, message genérico y requestId.
      expect(sent.body).toEqual({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Ocurrió un error inesperado.',
          requestId: 'req-500',
        },
      });
      const raw = JSON.stringify(sent.body);
      expect(raw).not.toMatch(
        /stack|password|hunter2|db\.internal|5432|SELECT|repo\.js|ECONNREFUSED|undefined \(/,
      );
      expect(sent.headers['X-Request-Id']).toBe('req-500');

      // La causa sí queda en el log de error (servidor), no en la respuesta.
      expect(logger.error).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 500,
          code: 'INTERNAL_ERROR',
          err: thrown,
        }),
        'HttpErrorFilter',
      );
    });
  });

  it('el log de acceso del middleware refleja el 500 del filtro', () => {
    request(new Error('boom'));
    expect(logger.log).toHaveBeenCalledWith(
      expect.objectContaining({ msg: 'request completed', status: 500 }),
      'Http',
    );
  });
});
