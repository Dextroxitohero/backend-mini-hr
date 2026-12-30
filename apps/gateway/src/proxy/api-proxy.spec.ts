import { EventEmitter } from 'node:events';
import type {
  IncomingMessage,
  OutgoingHttpHeaders,
  RequestOptions,
} from 'node:http';
import { PassThrough } from 'node:stream';
import { AppException } from '@app/common';
import type { Request, Response } from 'express';
import { createApiProxy } from './api-proxy';
import type { UpstreamRequestFn } from './api-proxy';
import { CLOSE_GRACE_MS, DISCARD_TIMEOUT_MS } from './discard-body';

/** Doble de ClientRequest: recibe el cuerpo y expone timeout/eventos. */
class FakeUpstream extends PassThrough {
  /** Conexión interna; el proxy vigila su `timeout`. */
  socket = Object.assign(new EventEmitter(), { setTimeout: jest.fn() });
  timeoutMs?: number;
  onTimeout?: () => void;
  received: Buffer[] = [];
  constructor() {
    super();
    this.on('data', (c: Buffer) => this.received.push(c));
  }
  setTimeout(ms: number, cb: () => void): this {
    this.timeoutMs = ms;
    this.onTimeout = cb;
    return this;
  }
}

/** Doble de la respuesta Express: un stream escribible con writeHead. */
class FakeResponse extends PassThrough {
  status?: number;
  sentHeaders?: OutgoingHttpHeaders;
  headersSent = false;
  setHeader = jest.fn();
  body: Buffer[] = [];
  constructor() {
    super();
    this.on('data', (c: Buffer) => this.body.push(c));
  }
  writeHead(status: number, headers: OutgoingHttpHeaders): this {
    this.status = status;
    this.sentHeaders = headers;
    this.headersSent = true;
    return this;
  }
}

function fakeRequest(
  originalUrl: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    /** El cliente no termina de subir el cuerpo. */
    unfinished?: boolean;
  } = {},
) {
  const req = Object.assign(new PassThrough(), {
    originalUrl,
    method: opts.method ?? 'GET',
    headers: { 'x-request-id': 'req-1', host: 'app.test', ...opts.headers },
    ip: '198.51.100.4',
    protocol: 'https',
    socket: new PassThrough(),
  });
  if (opts.unfinished) req.write(opts.body ?? '');
  else req.end(opts.body ?? '');
  return req;
}

function setup(target = 'http://api.internal:3001') {
  const upstream = new FakeUpstream();
  const calls: { url: URL; options: RequestOptions }[] = [];
  let respond: ((res: IncomingMessage) => void) | undefined;
  const request: UpstreamRequestFn = (url, options, onResponse) => {
    calls.push({ url, options });
    respond = onResponse;
    return upstream as never;
  };
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const proxy = createApiProxy({
    target,
    timeoutMs: 5000,
    maxBodyBytes: 16,
    logger,
    request,
  });
  const res = new FakeResponse();
  const next = jest.fn<void, [unknown?]>();
  const run = (req: ReturnType<typeof fakeRequest>) =>
    proxy(req as unknown as Request, res as unknown as Response, next);
  const reply = (
    status: number,
    headers: Record<string, string>,
    body: string,
  ) => {
    const upstreamRes = Object.assign(new PassThrough(), {
      statusCode: status,
      headers,
    });
    respond!(upstreamRes as unknown as IncomingMessage);
    upstreamRes.end(body);
  };
  return { upstream, calls, logger, res, next, run, reply };
}

const tick = () => new Promise((r) => setImmediate(r));

function codeOf(next: jest.Mock<void, [unknown?]>): string | undefined {
  const error = next.mock.calls[0]?.[0];
  return error instanceof AppException ? error.code : undefined;
}

describe('createApiProxy', () => {
  it('fuera de /api/v1 pasa al siguiente handler sin tocar la red', () => {
    const t = setup();
    t.run(fakeRequest('/health'));
    expect(t.next).toHaveBeenCalledWith();
    expect(t.calls).toHaveLength(0);
  });

  it('ruta que escapa del prefijo -> 400 BAD_REQUEST', () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/../admin'));
    expect(codeOf(t.next)).toBe('BAD_REQUEST');
    expect(t.calls).toHaveLength(0);
  });

  it('Content-Length mayor al límite -> 413 sin contactar a la API', () => {
    const t = setup();
    t.run(
      fakeRequest('/api/v1/x', {
        method: 'POST',
        headers: { 'content-length': '17' },
      }),
    );
    expect(codeOf(t.next)).toBe('PAYLOAD_TOO_LARGE');
    expect(t.calls).toHaveLength(0);
  });

  it('reenvía método, ruta, query, cabeceras saneadas y cuerpo', async () => {
    const t = setup('http://api.internal:3001/internal/');
    t.run(
      fakeRequest('/api/v1/cosas?limit=5', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-mini-hr-user': 'admin',
        },
        body: '{"a":1}',
      }),
    );
    await tick();

    expect(t.calls[0].url.href).toBe(
      'http://api.internal:3001/internal/api/v1/cosas?limit=5',
    );
    expect(t.calls[0].options.method).toBe('POST');
    expect(t.calls[0].options.headers).toMatchObject({
      'content-type': 'application/json',
      'x-request-id': 'req-1',
      'x-forwarded-for': '198.51.100.4',
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'app.test',
    });
    expect(t.calls[0].options.headers).not.toHaveProperty('x-mini-hr-user');
    expect(t.upstream.timeoutMs).toBe(5000);
    expect(Buffer.concat(t.upstream.received).toString()).toBe('{"a":1}');
  });

  it('devuelve estado, cabeceras filtradas y cuerpo de la API', async () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/teapot'));
    t.reply(
      418,
      { 'content-type': 'text/plain', 'x-powered-by': 'Express' },
      'té',
    );
    await tick();

    expect(t.res.status).toBe(418);
    expect(t.res.sentHeaders).toEqual({
      'content-type': 'text/plain',
      'x-request-id': 'req-1',
    });
    expect(Buffer.concat(t.res.body).toString()).toBe('té');
    expect(t.next).not.toHaveBeenCalled();
  });

  it('cuerpo en streaming que supera el límite -> 413', async () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/x', { method: 'POST', body: 'x'.repeat(40) }));
    await tick();
    expect(codeOf(t.next)).toBe('PAYLOAD_TOO_LARGE');
  });

  it('error de red -> 502 UPSTREAM_ERROR y causa solo en el log', () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/x'));
    t.upstream.emit('error', new Error('connect ECONNREFUSED 10.0.0.5:3001'));

    expect(codeOf(t.next)).toBe('UPSTREAM_ERROR');
    expect(t.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'connect ECONNREFUSED 10.0.0.5:3001' }),
      'ApiProxy',
    );
  });

  it('inactividad de la API -> 502 UPSTREAM_ERROR una sola vez', () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/x'));
    t.upstream.onTimeout!();
    t.upstream.emit('error', new Error('socket hang up'));
    expect(t.next).toHaveBeenCalledTimes(1);
    expect(codeOf(t.next)).toBe('UPSTREAM_ERROR');
  });

  it('si la respuesta ya empezó, un error corta la conexión en vez de responder', () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/x'));
    t.reply(200, {}, '');
    const destroy = jest.spyOn(t.res, 'destroy');
    t.upstream.emit('error', new Error('reset'));
    expect(t.next).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalledWith(expect.any(AppException));
  });

  it('al terminar la petición interna deja de vigilar su socket, que vuelve al pool', async () => {
    const t = setup();
    t.run(fakeRequest('/api/v1/x'));
    t.reply(200, {}, 'ok');
    expect(t.upstream.socket.listenerCount('timeout')).toBe(1);
    t.upstream.destroy();
    await tick();
    expect(t.upstream.socket.listenerCount('timeout')).toBe(0);
    expect(t.res.listenerCount('drain')).toBe(0);
    expect(t.logger.error).not.toHaveBeenCalled();
  });

  describe('tope de tiempo al descartar el cuerpo', () => {
    beforeEach(() =>
      jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }),
    );
    afterEach(() => jest.useRealTimers());

    type Setup = ReturnType<typeof setup>;
    it.each<[string, (t: Setup) => void]>([
      ['502', (t) => t.upstream.emit('error', new Error('reset'))],
      ['respuesta anticipada de la API', (t) => t.reply(404, {}, 'no')],
    ])('%s: cierra la conexión al agotarlo', async (_label, settle) => {
      const t = setup();
      const req = fakeRequest('/api/v1/x', {
        method: 'POST',
        body: 'x',
        unfinished: true,
      });
      t.next.mockImplementation(() => t.res.end());
      t.run(req);
      settle(t);
      await tick();
      expect(t.res.writableFinished).toBe(true);

      jest.advanceTimersByTime(DISCARD_TIMEOUT_MS - 1);
      expect(req.socket.destroyed).toBe(false);
      jest.advanceTimersByTime(1);
      expect(req.socket.destroyed).toBe(true);
    });

    it('413 por Content-Length: no lee, anuncia el cierre y solo espera el margen', async () => {
      const t = setup();
      const req = fakeRequest('/api/v1/x', {
        method: 'POST',
        headers: { 'content-length': '17' },
        body: 'x',
        unfinished: true,
      });
      t.next.mockImplementation(() => t.res.end());
      t.run(req);
      await tick();
      expect(t.res.setHeader).toHaveBeenCalledWith('Connection', 'close');
      expect(req.readableFlowing).toBe(false);

      jest.advanceTimersByTime(CLOSE_GRACE_MS - 1);
      expect(req.socket.destroyed).toBe(false);
      jest.advanceTimersByTime(1);
      expect(req.socket.destroyed).toBe(true);
    });
  });

  it('respuesta anticipada: suelta la petición interna y no le envía más cuerpo', async () => {
    const t = setup();
    const req = fakeRequest('/api/v1/x', {
      method: 'POST',
      body: 'a',
      unfinished: true,
    });
    t.run(req);
    await tick();
    t.reply(404, {}, 'no');
    await tick();
    req.end('b');
    await tick();

    expect(t.upstream.destroyed).toBe(true);
    expect(Buffer.concat(t.upstream.received).toString()).toBe('a');
    expect(req.readableEnded).toBe(true);
    expect(req.socket.destroyed).toBe(false);
  });
});
