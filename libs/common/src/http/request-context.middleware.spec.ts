import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { ServerResponse } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Request, Response } from 'express';
import { JsonLogger } from '../logging';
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

  it('con pipelining, cada petición registra su propio requestId', async () => {
    const lines: { msg: string; requestId?: string; status: number }[] = [];
    const jsonLogger = new JsonLogger({
      service: 'test',
      levels: ['log'],
      write: (line) => lines.push(JSON.parse(line) as (typeof lines)[number]),
    });
    const pipelined = requestContextMiddleware(jsonLogger);
    const ids = ['uno', 'dos', 'tres'];
    const pending: ServerResponse[] = [];
    const server = createServer((req, res) => {
      pipelined(req as Request, res as Response, () => {
        res.statusCode = 200 + pending.push(res);
        if (pending.length < ids.length) return;
        // Ya están las tres en la conexión: se contestan de la última a la
        // primera, y Node retiene las posteriores hasta que sale la primera.
        for (const waiting of [...pending].reverse()) waiting.end('ok');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const { port } = server.address() as AddressInfo;
      const received = await new Promise<string>((resolve, reject) => {
        let text = '';
        connect(port, '127.0.0.1')
          .on('data', (chunk) => (text += chunk.toString()))
          .on('end', () => resolve(text))
          .on('error', reject)
          .write(
            ids
              .map(
                (id, i) =>
                  `GET /${id} HTTP/1.1\r\nHost: x\r\nX-Request-Id: ${id}\r\n` +
                  (i === ids.length - 1 ? 'Connection: close\r\n\r\n' : '\r\n'),
              )
              .join(''),
          );
      });
      expect(
        [...received.matchAll(/^X-Request-Id: (.+?)\r$/gm)].map((m) => m[1]),
      ).toEqual(ids);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(
      lines.map(({ msg, status, requestId }) => [msg, status, requestId]),
    ).toEqual([
      ['request completed', 201, 'uno'],
      ['request completed', 202, 'dos'],
      ['request completed', 203, 'tres'],
    ]);
  });
});
