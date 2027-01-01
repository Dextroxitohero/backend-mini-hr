import { Agent, createServer, request } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { GatewayModule } from '../gateway.module';
import { configureHttpApp } from '../http-app';
import { CLOSE_GRACE_MS, DISCARD_TIMEOUT_MS } from './discard-body';

const logError = jest.fn();
const testLogger: LoggerService = {
  log: () => undefined,
  error: logError,
  warn: () => undefined,
};

const MAX_BODY_BYTES = 1024 * 1024;
const BODY_BYTES = 900 * 1024;
const FIRST_PART_BYTES = 64 * 1024;

// Cliente, Gateway y API comparten proceso: si la máquina va cargada, su bucle de
// eventos se para (con 1 CPU, más de 500 ms) y el proxy lo ve como inactividad de
// la API. Solo las pruebas que miden esa inactividad usan el límite corto, que es
// el mínimo que admite la configuración; las demás, el de producción.
const PROXY_TIMEOUT_MS = 15_000;
const STALL_TIMEOUT_MS = 1_000;
jest.setTimeout(15_000);

interface Reply {
  status: number;
  connection?: string;
  body: string;
}

/**
 * Cliente sobre un único socket: controla cuándo se envía cada parte del
 * cuerpo, así que el fallo del upstream siempre ocurre a media subida.
 */
class RawClient {
  private buffer = '';
  /** Respuesta en curso: se analiza una vez, no con cada trozo recibido. */
  private pending?: { head: string; bodyStart: number; total: number };
  private closed = false;
  private wake: () => void = () => undefined;

  private constructor(private readonly socket: Socket) {
    socket.setEncoding('latin1');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.wake();
    });
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.closed = true;
      this.wake();
    });
  }

  static async open(port: number): Promise<RawClient> {
    const socket = connect(port, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve);
      socket.once('error', reject);
    });
    return new RawClient(socket);
  }

  write(data: string | Buffer): void {
    this.socket.write(data);
  }

  /** Siguiente respuesta (todas llevan `Content-Length`). */
  async next(): Promise<Reply> {
    for (;;) {
      this.pending ??= this.parseHead();
      if (this.pending && this.buffer.length >= this.pending.total) {
        const { head, bodyStart, total } = this.pending;
        this.pending = undefined;
        const body = this.buffer.slice(bodyStart, total);
        this.buffer = this.buffer.slice(total);
        const connection = /^connection: (.*)$/im.exec(head)?.[1];
        return { status: Number(head.split(' ')[1]), connection, body };
      }
      if (this.closed) throw new Error('conexión cerrada sin respuesta');
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
  }

  private parseHead() {
    const end = this.buffer.indexOf('\r\n\r\n');
    if (end < 0) return undefined;
    const head = this.buffer.slice(0, end);
    const length = Number(/content-length: (\d+)/i.exec(head)?.[1]);
    const bodyStart = end + 4;
    return { head, bodyStart, total: bodyStart + length };
  }

  /** Bytes recibidos hasta que el servidor cierra la conexión. */
  async untilClosed(): Promise<string> {
    while (!this.closed) {
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
    return this.buffer;
  }

  pause(): void {
    this.socket.pause();
  }

  resume(): void {
    this.socket.resume();
  }

  close(): void {
    this.socket.destroy();
  }
}

/** `POST` con un cliente HTTP real; resuelve al recibir toda la respuesta. */
function postWith(
  agent: Agent,
  port: number,
  size: number,
  chunked = false,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        agent,
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: '/api/v1/cosas',
        headers: chunked
          ? { 'transfer-encoding': 'chunked' }
          : { 'content-length': size },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            connection: res.headers.connection,
            body,
          }),
        );
      },
    );
    // Tras la respuesta completa, un corte de la subida ya no importa.
    req.on('error', reject);
    req.end(Buffer.alloc(size, 'x'));
  });
}

const post = (framing: string, path = '/api/v1/cosas') =>
  `POST ${path} HTTP/1.1\r\nHost: app.test\r\nX-Request-Id: req-1\r\n${framing}\r\n\r\n`;
const GET_NEXT =
  'GET /api/v1/siguiente HTTP/1.1\r\nHost: app.test\r\nX-Request-Id: req-2\r\n\r\n';

/** Responde tras el primer trozo, no lee más y deja viva su conexión. */
const replyWithoutReading =
  (status: number): RequestListener =>
  (req, res) => {
    req.once('data', () => {
      req.pause();
      res.writeHead(status, { 'content-length': 2 });
      res.end('no');
    });
  };

describe('Gateway: keep-alive con el cuerpo a medio subir (BE-01-FIX-08/09/10)', () => {
  let app: NestExpressApplication | undefined;
  let upstream: Server;
  let client: RawClient;
  let port: number;

  async function start(
    onPost: RequestListener,
    {
      nodeEnv = 'test',
      timeoutMs = PROXY_TIMEOUT_MS,
    }: { nodeEnv?: 'test' | 'production'; timeoutMs?: number } = {},
  ): Promise<void> {
    logError.mockClear();
    upstream = createServer((req, res) => {
      if (req.method === 'POST') {
        onPost(req, res);
        return;
      }
      res.writeHead(200, { 'content-length': 2 });
      res.end('ok');
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, '127.0.0.1', resolve),
    );
    const config = {
      NODE_ENV: nodeEnv,
      API_INTERNAL_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      GATEWAY_READINESS_TIMEOUT_MS: 500,
      GATEWAY_PROXY_TIMEOUT_MS: timeoutMs,
      GATEWAY_MAX_BODY_BYTES: MAX_BODY_BYTES,
      GATEWAY_TRUSTED_PROXY_HOPS: 0,
      GATEWAY_WEBHOOK_RATE_LIMIT: 600,
    };
    const moduleRef = await Test.createTestingModule({
      imports: [GatewayModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
      bodyParser: false,
    });
    configureHttpApp(app, config, testLogger);
    await app.listen(0, '127.0.0.1');
    const server = app.getHttpServer();
    port = (server.address() as AddressInfo).port;
    client = await RawClient.open(port);
  }

  afterEach(async () => {
    client.close();
    await app?.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });

  it.each<[string, number, RequestListener, number]>([
    ['corta la conexión', 502, (req) => req.socket.destroy(), PROXY_TIMEOUT_MS],
    ['no responde (timeout)', 502, (req) => req.pause(), STALL_TIMEOUT_MS],
    [
      'responde 304',
      502,
      (_req, res) => {
        res.writeHead(304);
        res.end();
      },
      PROXY_TIMEOUT_MS,
    ],
    [
      'responde 401 sin leer todo el cuerpo y cierra',
      401,
      (req, res) => {
        // Consume lo ya enviado para cerrar con FIN y no con RST.
        let seen = 0;
        req.on('data', (chunk: Buffer) => {
          seen += chunk.length;
          if (seen < FIRST_PART_BYTES) return;
          res.writeHead(401, { 'content-length': 2, connection: 'close' });
          res.end('no');
        });
      },
      PROXY_TIMEOUT_MS,
    ],
  ])(
    'la API interna %s: el cliente recibe %i y la conexión sigue útil',
    async (_label, status, onPost, timeoutMs) => {
      await start(onPost, { timeoutMs });
      client.write(post(`Content-Length: ${BODY_BYTES}`));
      client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));

      const failed = await client.next();
      expect(failed.status).toBe(status);
      if (status === 502) {
        expect(JSON.parse(failed.body)).toMatchObject({
          error: { code: 'UPSTREAM_ERROR', requestId: 'req-1' },
        });
      }

      client.write(Buffer.alloc(BODY_BYTES - FIRST_PART_BYTES, 'x'));
      client.write(GET_NEXT);
      expect(await client.next()).toMatchObject({ status: 200, body: 'ok' });
    },
  );

  it('sigue aplicando el límite de cuerpo: 413 completo y cierre anunciado', async () => {
    let received = 0;
    await start((req) => {
      req.on('data', (chunk: Buffer) => (received += chunk.length));
      req.on('error', () => undefined);
    });
    const size = MAX_BODY_BYTES + FIRST_PART_BYTES;
    client.write(post('Transfer-Encoding: chunked'));
    client.write(`${size.toString(16)}\r\n`);
    client.write(Buffer.alloc(size, 'x'));

    const rejected = await client.next();
    expect(rejected.status).toBe(413);
    expect(JSON.parse(rejected.body)).toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE', requestId: 'req-1' },
    });
    expect(received).toBeLessThanOrEqual(MAX_BODY_BYTES);

    await expect(client.next()).rejects.toThrow('conexión cerrada');
  });

  describe.each([404, 401, 413])(
    'la API interna responde %i sin leer el cuerpo y mantiene su conexión',
    (status) => {
      it('cuerpo partido: la conexión sigue útil', async () => {
        await start(replyWithoutReading(status));
        client.write(post(`Content-Length: ${BODY_BYTES}`));
        client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));
        expect(await client.next()).toMatchObject({ status, body: 'no' });

        client.write(Buffer.alloc(BODY_BYTES - FIRST_PART_BYTES, 'x'));
        client.write(GET_NEXT);
        expect(await client.next()).toMatchObject({ status: 200, body: 'ok' });
      });

      it('cuerpo de golpe: la conexión sigue útil', async () => {
        await start(replyWithoutReading(status));
        client.write(post(`Content-Length: ${BODY_BYTES}`));
        client.write(Buffer.alloc(BODY_BYTES, 'x'));
        client.write(GET_NEXT);
        expect(await client.next()).toMatchObject({ status, body: 'no' });
        expect(await client.next()).toMatchObject({ status: 200, body: 'ok' });
      });
    },
  );

  // Con `maxSockets: 1`, si el cuerpo no cabe en los búferes del sistema, el
  // agente no suelta su socket hasta que el Gateway lo destruye: cada 413 cuesta
  // `CLOSE_GRACE_MS` antes de la siguiente petición. Por eso las 20 secuencias se
  // reparten entre agentes simultáneos y el timeout cuenta ese margen.
  const AGENTS = 10;
  const ROUNDS = 2;

  // 3 veces el límite: el cuerpo siempre supera también el tope de descarte.
  it.each<[string, number, boolean]>([
    ['Content-Length, algo mayor', MAX_BODY_BYTES + FIRST_PART_BYTES, false],
    ['Content-Length, 3 veces mayor', 3 * MAX_BODY_BYTES, false],
    ['chunked, 3 veces mayor', 3 * MAX_BODY_BYTES, true],
  ])(
    'agente keep-alive, 413 (%s): lo recibe completo y la siguiente petición funciona',
    async (_label, size, chunked) => {
      await start((req, res) => {
        req.on('error', () => undefined);
        req.on('end', () => {
          res.writeHead(200, { 'content-length': 2 });
          res.end('ok');
        });
        req.resume();
      });
      const runAgent = async (): Promise<void> => {
        const agent = new Agent({ keepAlive: true, maxSockets: 1 });
        try {
          for (let i = 0; i < ROUNDS; i++) {
            const rejected = await postWith(agent, port, size, chunked);
            expect(rejected).toMatchObject({
              status: 413,
              connection: 'close',
            });
            expect(JSON.parse(rejected.body)).toMatchObject({
              error: { code: 'PAYLOAD_TOO_LARGE' },
            });
            expect(await postWith(agent, port, 200)).toMatchObject({
              status: 200,
              body: 'ok',
            });
          }
        } finally {
          agent.destroy();
        }
      };
      await Promise.all(Array.from({ length: AGENTS }, runAgent));
    },
    ROUNDS * CLOSE_GRACE_MS + 5_000,
  );

  // Sin tope, el Gateway leería los 8 MiB y respondería a la siguiente petición.
  it.each<[string, number, string, RequestListener]>([
    [
      '413 del Gateway',
      413,
      `Content-Length: ${8 * MAX_BODY_BYTES}`,
      () => undefined,
    ],
    ['502', 502, 'Transfer-Encoding: chunked', (req) => req.socket.destroy()],
    [
      'respuesta anticipada de la API',
      401,
      'Transfer-Encoding: chunked',
      replyWithoutReading(401),
    ],
  ])(
    'tope de bytes tras %s: responde %i y cierra al superarlo',
    async (_label, status, framing, onPost) => {
      await start(onPost);
      const chunked = framing.startsWith('Transfer');
      const size = 8 * MAX_BODY_BYTES;
      client.write(post(framing));
      if (chunked) client.write(`${size.toString(16)}\r\n`);
      client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));
      expect((await client.next()).status).toBe(status);

      client.write(Buffer.alloc(size - FIRST_PART_BYTES, 'x'));
      if (chunked) client.write('\r\n0\r\n\r\n');
      client.write(GET_NEXT);
      await expect(client.next()).rejects.toThrow('conexión cerrada');
    },
  );

  // Al responder, los dos casos son iguales para el Gateway: por eso no anuncia
  // el cierre solo en el segundo (ver `discardBody`).
  it.each<[string, number, boolean]>([
    ['cabe en el límite: la conexión sigue útil', BODY_BYTES, true],
    ['supera el tope: la conexión se cierra', 3 * MAX_BODY_BYTES, false],
  ])(
    'límite conocido, 502 con un cuerpo chunked cuyo resto %s',
    async (_label, size, reusable) => {
      await start((req) => req.socket.destroy());
      const chunk = `${FIRST_PART_BYTES.toString(16)}\r\n${'x'.repeat(FIRST_PART_BYTES)}\r\n`;
      client.write(post('Transfer-Encoding: chunked'));
      client.write(chunk);
      const failed = await client.next();
      expect(failed).toMatchObject({ status: 502, connection: 'keep-alive' });

      client.write(chunk.repeat(size / FIRST_PART_BYTES - 1) + '0\r\n\r\n');
      client.write(GET_NEXT);
      if (reusable) {
        expect(await client.next()).toMatchObject({ status: 200, body: 'ok' });
      } else {
        await expect(client.next()).rejects.toThrow('conexión cerrada');
      }
    },
  );

  describe('la API interna se estanca con la respuesta a medias', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const startStall = (onPost: RequestListener) =>
      start(onPost, { timeoutMs: STALL_TIMEOUT_MS });
    const LARGE_BYTES = 32 * 1024 * 1024;

    /** Envía `sent` bytes de los `declared` y se detiene. */
    const stallAfter =
      (sent: number, declared: number, onClose = () => undefined) =>
      (...[req, res]: Parameters<RequestListener>): void => {
        req.socket.on('close', onClose);
        req.resume();
        res.writeHead(200, { 'content-length': declared });
        res.write(Buffer.alloc(sent, 'p'));
      };

    it('corta al cliente, libera la conexión interna y lo registra', async () => {
      let released: () => void = () => undefined;
      const upstreamClosed = new Promise<undefined>((resolve) => {
        released = () => resolve(undefined);
      });
      await startStall(
        stallAfter(7, 1000, () => {
          released();
          return undefined;
        }),
      );
      client.write(post('Content-Length: 2', '/api/v1/cosas?token=secreto'));
      client.write('{}');

      const received = await client.untilClosed();
      expect(received).toMatch(/^HTTP\/1\.1 200 /);
      expect(received.endsWith('\r\n\r\nppppppp')).toBe(true);
      await upstreamClosed;
      expect(logError.mock.calls).toEqual([
        [
          {
            msg: 'upstream response stalled',
            method: 'POST',
            path: '/api/v1/cosas',
            reason: 'timeout',
          },
          'ApiProxy',
        ],
      ]);
    });

    it('una respuesta lenta pero activa no se corta', async () => {
      const parts = 8;
      await startStall((req, res) => {
        req.resume();
        res.writeHead(200, { 'content-length': parts });
        let sent = 0;
        const timer = setInterval(() => {
          res.write('p');
          if (++sent === parts) {
            clearInterval(timer);
            res.end();
          }
        }, STALL_TIMEOUT_MS / 4);
      });
      client.write(post('Content-Length: 0'));
      expect(await client.next()).toMatchObject({
        status: 200,
        body: 'p'.repeat(parts),
      });
      expect(logError).not.toHaveBeenCalled();
    });

    it('un cliente que tarda en leer no cuenta como inactividad de la API', async () => {
      await startStall((req, res) => {
        req.resume();
        res.writeHead(200, { 'content-length': LARGE_BYTES });
        res.end(Buffer.alloc(LARGE_BYTES, 'p'));
      });
      client.pause();
      client.write(post('Content-Length: 0'));
      await wait(STALL_TIMEOUT_MS * 2);
      expect(logError).not.toHaveBeenCalled();
      client.resume();
      expect((await client.next()).body).toHaveLength(LARGE_BYTES);
    });

    it('si el cliente se pone al día y la API sigue estancada, corta', async () => {
      await startStall(stallAfter(LARGE_BYTES, LARGE_BYTES + 1));
      client.pause();
      client.write(post('Content-Length: 0'));
      await wait(STALL_TIMEOUT_MS * 2);
      expect(logError).not.toHaveBeenCalled();
      client.resume();
      expect((await client.untilClosed()).length).toBeGreaterThan(LARGE_BYTES);
      expect(logError).toHaveBeenCalledTimes(1);
    });
  });

  describe('cuerpos que el Gateway no reenvía', () => {
    const LOCAL: [string, number, 'test' | 'production'][] = [
      ['/health', 404, 'test'],
      ['/no-existe', 404, 'test'],
      ['/api/v1/..%2fadmin', 400, 'test'],
      ['/api/v1/openapi.json', 404, 'production'],
    ];
    const start502 = (nodeEnv: 'test' | 'production') =>
      start((req) => req.socket.destroy(), { nodeEnv });

    it.each(LOCAL)(
      'POST %s: un cuerpo dentro del límite deja la conexión útil',
      async (path, status, nodeEnv) => {
        await start502(nodeEnv);
        client.write(post(`Content-Length: ${BODY_BYTES}`, path));
        client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));
        expect((await client.next()).status).toBe(status);
        client.write(Buffer.alloc(BODY_BYTES - FIRST_PART_BYTES, 'x'));
        client.write(GET_NEXT);
        expect(await client.next()).toMatchObject({ status: 200, body: 'ok' });
      },
    );

    it.each(LOCAL)(
      'POST %s: un Content-Length excesivo anuncia el cierre y cierra',
      async (path, status, nodeEnv) => {
        await start502(nodeEnv);
        client.write(post(`Content-Length: ${8 * MAX_BODY_BYTES}`, path));
        client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));
        expect(await client.next()).toMatchObject({
          status,
          connection: 'close',
        });
        expect(await client.untilClosed()).toBe('');
      },
    );

    it.each(LOCAL)(
      'POST %s: un cuerpo chunked que supera el tope cierra la conexión',
      async (path, status, nodeEnv) => {
        await start502(nodeEnv);
        const size = 8 * MAX_BODY_BYTES;
        client.write(post('Transfer-Encoding: chunked', path));
        client.write(`${size.toString(16)}\r\n`);
        client.write(Buffer.alloc(FIRST_PART_BYTES, 'x'));
        expect((await client.next()).status).toBe(status);
        client.write(Buffer.alloc(size - FIRST_PART_BYTES, 'x'));
        client.write('\r\n0\r\n\r\n');
        client.write(GET_NEXT);
        await expect(client.next()).rejects.toThrow('conexión cerrada');
      },
    );

    it('un cliente que gotea no retiene la conexión más de ~5 s', async () => {
      await start502('test');
      const startedAt = Date.now();
      client.write(post(`Content-Length: ${BODY_BYTES}`, '/no-existe'));
      // El máximo se cuenta en gotas, no con el reloj: si la máquina se para, el
      // intervalo no recupera las perdidas y la cuenta no crece.
      const DRIP_MS = 100;
      let drips = 0;
      const drip = setInterval(() => {
        drips += 1;
        client.write('x');
      }, DRIP_MS);
      try {
        expect((await client.next()).status).toBe(404);
        await client.untilClosed();
      } finally {
        clearInterval(drip);
      }
      const elapsed = Date.now() - startedAt;
      expect(elapsed).toBeGreaterThan(
        DISCARD_TIMEOUT_MS - CLOSE_GRACE_MS - 100,
      );
      expect(drips).toBeLessThan(DISCARD_TIMEOUT_MS / DRIP_MS);
    }, 10_000);
  });
});
