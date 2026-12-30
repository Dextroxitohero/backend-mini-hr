import { Agent, createServer, request } from 'node:http';
import type { RequestListener, Server } from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { GatewayModule } from '../gateway.module';
import { configureHttpApp } from '../http-app';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const MAX_BODY_BYTES = 1024 * 1024;
const BODY_BYTES = 900 * 1024;
const FIRST_PART_BYTES = 64 * 1024;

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
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end >= 0) {
        const head = this.buffer.slice(0, end);
        const length = Number(/content-length: (\d+)/i.exec(head)?.[1]);
        const total = end + 4 + length;
        if (this.buffer.length >= total) {
          const body = this.buffer.slice(end + 4, total);
          this.buffer = this.buffer.slice(total);
          return { status: Number(head.split(' ')[1]), body };
        }
      }
      if (this.closed) throw new Error('conexión cerrada sin respuesta');
      await new Promise<void>((resolve) => (this.wake = resolve));
    }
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

const post = (framing: string) =>
  `POST /api/v1/cosas HTTP/1.1\r\nHost: app.test\r\nX-Request-Id: req-1\r\n${framing}\r\n\r\n`;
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

describe('Gateway: keep-alive con el cuerpo a medio subir (BE-01-FIX-08/09)', () => {
  let app: NestExpressApplication | undefined;
  let upstream: Server;
  let client: RawClient;
  let port: number;

  async function start(onPost: RequestListener): Promise<void> {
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
      NODE_ENV: 'test' as const,
      API_INTERNAL_URL: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
      GATEWAY_READINESS_TIMEOUT_MS: 500,
      GATEWAY_PROXY_TIMEOUT_MS: 300,
      GATEWAY_MAX_BODY_BYTES: MAX_BODY_BYTES,
      GATEWAY_TRUSTED_PROXY_HOPS: 0,
    };
    const moduleRef = await Test.createTestingModule({
      imports: [GatewayModule.forRoot(config)],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
      bodyParser: false,
    });
    configureHttpApp(app, config, silentLogger);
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

  it.each<[string, number, RequestListener]>([
    ['corta la conexión', 502, (req) => req.socket.destroy()],
    ['no responde (timeout)', 502, (req) => req.pause()],
    [
      'responde 304',
      502,
      (_req, res) => {
        res.writeHead(304);
        res.end();
      },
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
    ],
  ])(
    'la API interna %s: el cliente recibe %i y la conexión sigue útil',
    async (_label, status, onPost) => {
      await start(onPost);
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
      expect(await client.next()).toEqual({ status: 200, body: 'ok' });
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
        expect(await client.next()).toEqual({ status, body: 'no' });

        client.write(Buffer.alloc(BODY_BYTES - FIRST_PART_BYTES, 'x'));
        client.write(GET_NEXT);
        expect(await client.next()).toEqual({ status: 200, body: 'ok' });
      });

      it('cuerpo de golpe: la conexión sigue útil', async () => {
        await start(replyWithoutReading(status));
        client.write(post(`Content-Length: ${BODY_BYTES}`));
        client.write(Buffer.alloc(BODY_BYTES, 'x'));
        client.write(GET_NEXT);
        expect(await client.next()).toEqual({ status, body: 'no' });
        expect(await client.next()).toEqual({ status: 200, body: 'ok' });
      });
    },
  );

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
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });
      try {
        for (let i = 0; i < 20; i++) {
          const rejected = await postWith(agent, port, size, chunked);
          expect(rejected).toMatchObject({ status: 413, connection: 'close' });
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
    },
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
});
