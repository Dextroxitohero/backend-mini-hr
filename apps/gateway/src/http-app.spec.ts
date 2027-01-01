import { createHash } from 'node:crypto';
import { createServer, request } from 'node:http';
import type {
  IncomingHttpHeaders,
  OutgoingHttpHeaders,
  Server,
} from 'node:http';
import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { NodeEnv } from '@app/config';
import { GatewayModule } from './gateway.module';
import { configureHttpApp } from './http-app';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

// `fetch` añade `Cache-Control: no-cache` a las peticiones condicionales y eso
// oculta el 304 de Express: se usa node:http.
function send(
  url: string,
  headers: Record<string, string> = {},
  body?: Buffer,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const method = body ? 'POST' : 'GET';
    const req = request(url, { method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** Un único socket, para decidir cuándo se envía cada parte del cuerpo. */
async function rawClient(base: string) {
  const { hostname, port } = new URL(base);
  const socket = connect(Number(port), hostname);
  let output = '';
  let closed = false;
  let wake = (): void => undefined;
  socket.setEncoding('latin1');
  socket.on('data', (chunk: string) => {
    output += chunk;
    wake();
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    closed = true;
    wake();
  });
  await new Promise<void>((resolve) => socket.once('connect', resolve));
  return {
    write: (data: string) => void socket.write(data),
    /** Lo recibido desde la última vez, al cumplir `pattern` o al cerrarse. */
    async until(pattern: RegExp): Promise<string> {
      while (!pattern.test(output) && !closed) {
        await new Promise<void>((resolve) => (wake = resolve));
      }
      const received = output;
      output = '';
      return received;
    },
    close: () => void socket.destroy(),
  };
}

/** ETag débil que Express calcula por defecto para un cuerpo. */
const expressEtag = (body: string): string => {
  const hash = createHash('sha1').update(body, 'utf8').digest('base64');
  return `W/"${Buffer.byteLength(body).toString(16)}-${hash.slice(0, 27)}"`;
};

const FUTURE = 'Fri, 01 Jan 2100 00:00:00 GMT';
const CONDITIONALS: [string, (etag: string) => Record<string, string>][] = [
  ['sin condicional', () => ({})],
  ['If-None-Match que coincide', (etag) => ({ 'if-none-match': etag })],
  ['If-None-Match: *', () => ({ 'if-none-match': '*' })],
  ['If-Modified-Since', () => ({ 'if-modified-since': FUTURE })],
];

describe('configureHttpApp del Gateway (BE-01-FIX-07)', () => {
  let app: NestExpressApplication;
  let upstream: Server;
  let received: IncomingHttpHeaders[];
  let bodies: Buffer[];
  /** Respuesta del API interno simulado. */
  let reply: { status: number; headers: OutgoingHttpHeaders; body: string };

  async function start(
    nodeEnv: NodeEnv = 'test',
    trustedHops = 0,
    webhookLimit = 600,
  ): Promise<string> {
    received = [];
    bodies = [];
    upstream = createServer((req, res) => {
      received.push(req.headers);
      req.on('data', (chunk: Buffer) => bodies.push(chunk));
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    });
    await new Promise<void>((resolve) =>
      upstream.listen(0, '127.0.0.1', resolve),
    );
    const { port } = upstream.address() as AddressInfo;
    const config = {
      NODE_ENV: nodeEnv,
      API_INTERNAL_URL: `http://127.0.0.1:${port}`,
      GATEWAY_READINESS_TIMEOUT_MS: 500,
      GATEWAY_PROXY_TIMEOUT_MS: 2000,
      GATEWAY_MAX_BODY_BYTES: 1024,
      GATEWAY_TRUSTED_PROXY_HOPS: trustedHops,
      GATEWAY_WEBHOOK_RATE_LIMIT: webhookLimit,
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
    return app.getUrl();
  }

  beforeEach(() => {
    reply = {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        etag: 'W/"upstream"',
      },
      body: '{"items":[]}',
    };
  });

  afterEach(async () => {
    await app.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
  });

  it.each<[string, number, number]>([
    ['/health', 200, 200],
    ['/ready', 503, 200],
    ['/no-existe', 404, 200],
    ['/api/v1/permissions', 200, 200],
    ['/api/v1/permissions', 401, 401],
    ['/api/v1/openapi.json', 200, 200],
  ])(
    '%s responde %i sin ETag ni 304 ante cualquier condicional',
    async (path, status, upstreamStatus) => {
      reply.status = upstreamStatus;
      const base = await start();
      const headers = { 'x-request-id': 'req-sintetico' };
      const reference = await send(`${base}${path}`, headers);
      const etag = path.startsWith('/api/v1/')
        ? 'W/"upstream"'
        : expressEtag(reference.body);

      for (const [label, conditional] of CONDITIONALS) {
        const res = await send(`${base}${path}`, {
          ...headers,
          ...conditional(etag),
        });
        expect({
          label,
          status: res.status,
          etag: res.headers.etag,
          requestId: res.headers['x-request-id'],
          cacheControl: res.headers['cache-control'],
          body: res.body,
        }).toEqual({
          label,
          status,
          etag: undefined,
          requestId: 'req-sintetico',
          cacheControl: reference.headers['cache-control'],
          body: reference.body,
        });
      }
    },
  );

  it('no reenvía los condicionales a la API interna', async () => {
    const base = await start();
    await send(`${base}/api/v1/permissions`, {
      'if-none-match': '*',
      'if-modified-since': FUTURE,
      'x-mini-hr-user': 'inyectado',
      accept: 'application/json',
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ accept: 'application/json' });
    expect(received[0]).not.toHaveProperty('if-none-match');
    expect(received[0]).not.toHaveProperty('if-modified-since');
    expect(received[0]).not.toHaveProperty('x-mini-hr-user');
  });

  it('reenvía el webhook de correo con sus cabeceras y los mismos bytes', async () => {
    reply = { status: 204, headers: {}, body: '' };
    const base = await start('production');
    // JSON con espacios y bytes que no son UTF-8: nada se reinterpreta.
    const body = Buffer.concat([
      Buffer.from('{ "a":  "ñ" }\n'),
      Buffer.from([0xff, 0x00]),
    ]);
    const signature = {
      'svix-id': 'msg_sintetico',
      'svix-timestamp': '1',
      'svix-signature': 'v1,a v1,b',
    };
    const res = await send(
      `${base}/webhooks/email-provider`,
      { ...signature, 'x-mini-hr-user': 'inyectado' },
      body,
    );
    expect(res.status).toBe(204);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject(signature);
    expect(received[0]).not.toHaveProperty('x-mini-hr-user');
    expect(Buffer.concat(bodies)).toEqual(body);
  });

  describe('límite del webhook por IP (L-5 de BE-07-005)', () => {
    const WEBHOOK = '/webhooks/email-provider';
    const from = (ip: string) => ({ 'x-forwarded-for': ip });

    it('por encima del límite: 429 con envelope y Retry-After, sin llegar a la API', async () => {
      reply = { status: 204, headers: {}, body: '' };
      const base = await start('production', 0, 3);
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) {
        const res = await send(`${base}${WEBHOOK}`, {}, Buffer.from('{}'));
        statuses.push(res.status);
      }
      // La query y otra cabecera de IP no dan otra cuenta.
      const res = await send(
        `${base}${WEBHOOK}?x=1`,
        { ...from('198.51.100.9'), 'x-request-id': 'req-sintetico' },
        Buffer.from('{}'),
      );
      expect(statuses).toEqual([204, 204, 204]);
      expect(res.status).toBe(429);
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
      expect(JSON.parse(res.body)).toMatchObject({
        error: { code: 'RATE_LIMITED', requestId: 'req-sintetico' },
      });
      expect(received).toHaveLength(3);
    });

    it('cada IP tiene su cuenta, según los saltos de confianza', async () => {
      const base = await start('test', 1, 1);
      const status = async (ip: string) =>
        (await send(`${base}${WEBHOOK}`, from(ip), Buffer.from('{}'))).status;
      expect(await status('198.51.100.1')).toBe(200);
      expect(await status('198.51.100.1')).toBe(429);
      expect(await status('198.51.100.2')).toBe(200);
    });

    it('los demás métodos también cuentan y se limitan (Q-3)', async () => {
      const base = await start('test', 0, 2);
      expect((await send(`${base}${WEBHOOK}`)).status).toBe(200);
      expect((await send(`${base}${WEBHOOK}`)).status).toBe(200);
      const post = await send(`${base}${WEBHOOK}`, {}, Buffer.from('{}'));
      expect(post.status).toBe(429);
      expect((await send(`${base}${WEBHOOK}`)).status).toBe(429);
      expect(received).toHaveLength(2);
    });

    describe('429 con el cuerpo a medio subir (Q-3)', () => {
      const GET_HEALTH = 'GET /health HTTP/1.1\r\nHost: app.test\r\n\r\n';

      /** Agota el límite, sube 10 bytes y espera al 429 sin enviar el resto. */
      async function rejectedUpload(framing: string, firstPart: string) {
        const base = await start('test', 0, 1);
        await send(`${base}${WEBHOOK}`, {}, Buffer.from('{}'));
        const client = await rawClient(base);
        client.write(
          `POST ${WEBHOOK} HTTP/1.1\r\nHost: app.test\r\n${framing}\r\n\r\n${firstPart}`,
        );
        const rejected = await client.until(/"RATE_LIMITED"[^]*\}\}$/);
        expect(rejected).toMatch(/^HTTP\/1\.1 429 /);
        expect(rejected).not.toMatch(/^connection: close/im);
        return client;
      }

      it('si el resto cabe en el máximo, la conexión sirve para otra petición', async () => {
        const client = await rejectedUpload(
          'Content-Length: 1000',
          'x'.repeat(10),
        );
        client.write('x'.repeat(990) + GET_HEALTH);
        expect(await client.until(/\r\n\r\n/)).toMatch(/^HTTP\/1\.1 200 /);
        client.close();
      });

      it('si lo supera, se cierra sin leerlo entero ni atender otra petición', async () => {
        const client = await rejectedUpload(
          'Transfer-Encoding: chunked',
          `a\r\n${'x'.repeat(10)}\r\n`,
        );
        // 2048 bytes; el máximo es 1024.
        client.write(`800\r\n${'x'.repeat(2048)}\r\n0\r\n\r\n${GET_HEALTH}`);
        // Sin el tope llegaría el 200 de /health.
        expect(await client.until(/\r\n\r\n/)).toBe('');
        client.close();
      });
    });

    it('no afecta a las demás rutas', async () => {
      const base = await start('test', 0, 1);
      for (let i = 0; i < 3; i++) {
        expect((await send(`${base}/api/v1/permissions`)).status).toBe(200);
        expect((await send(`${base}/health`)).status).toBe(200);
      }
      const body = Buffer.from('{}');
      expect((await send(`${base}${WEBHOOK}`, {}, body)).status).toBe(200);
      expect((await send(`${base}${WEBHOOK}`, {}, body)).status).toBe(429);
      expect((await send(`${base}/api/v1/permissions`)).status).toBe(200);
    });
  });

  it('un webhook no declarado responde 404 sin llegar a la API interna', async () => {
    const base = await start();
    const res = await send(`${base}/webhooks/stripe`, {}, Buffer.from('{}'));
    expect(res.status).toBe(404);
    expect(received).toHaveLength(0);
  });

  it('un 304 de la API interna se entrega como 502 con envelope', async () => {
    reply = { status: 304, headers: { etag: 'W/"upstream"' }, body: '' };
    const base = await start();
    const res = await send(`${base}/api/v1/permissions`, {
      'x-request-id': 'req-sintetico',
      'if-none-match': 'W/"upstream"',
    });
    expect(res.status).toBe(502);
    expect(res.headers.etag).toBeUndefined();
    expect(JSON.parse(res.body)).toMatchObject({
      error: { code: 'UPSTREAM_ERROR', requestId: 'req-sintetico' },
    });
  });

  it('conserva trust proxy, X-Powered-By y el bloqueo de OpenAPI', async () => {
    const base = await start('production', 1);
    const res = await send(`${base}/api/v1/permissions`, {
      'x-forwarded-for': '198.51.100.4',
    });
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(received[0]?.['x-forwarded-for']).toBe('198.51.100.4');

    const blocked = await send(`${base}/api/v1/openapi.json`, {
      'if-none-match': '*',
    });
    expect(blocked.status).toBe(404);
    expect(received).toHaveLength(1);
  });
});
