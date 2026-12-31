import { createHash } from 'node:crypto';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { LoggerService } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AUTHORIZATION_CONTEXT_PROVIDER } from '@app/authz';
import type { AuthorizationContext } from '@app/authz';
import type { NodeEnv } from '@app/config';
import { ApiModule } from './api.module';
import { configureHttpApp } from './http-app';

const silentLogger: LoggerService = {
  log: () => undefined,
  error: () => undefined,
  warn: () => undefined,
};

const contextWith = (permissions: string[]): AuthorizationContext => ({
  userId: 'usuario-sintetico',
  scope: 'tenant',
  tenantId: 'tenant-sintetico',
  companyAccess: { kind: 'unrestricted' },
  roles: [],
  permissions,
});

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
  method = 'GET',
): Promise<Reply> {
  return new Promise((resolve, reject) => {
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
    req.end();
  });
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
  ['If-None-Match distinto', () => ({ 'if-none-match': '"otro"' })],
  ['If-Modified-Since', () => ({ 'if-modified-since': FUTURE })],
  [
    'If-None-Match: * e If-Modified-Since',
    () => ({ 'if-none-match': '*', 'if-modified-since': FUTURE }),
  ],
];

describe('configureHttpApp de la API (BE-01-FIX-07)', () => {
  let app: NestExpressApplication;

  async function start(
    context: AuthorizationContext | null,
    nodeEnv: NodeEnv = 'test',
  ): Promise<string> {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ApiModule.forRoot({
          // Puerto 1 en loopback: /ready responde 503 sin infraestructura.
          DATABASE_URL: 'postgresql://127.0.0.1:1/sintetica',
          REDIS_URL: 'redis://127.0.0.1:1/0',
          API_READINESS_TIMEOUT_MS: 500,
        }),
      ],
    })
      .overrideProvider(AUTHORIZATION_CONTEXT_PROVIDER)
      .useValue({ getContext: () => Promise.resolve(context) })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureHttpApp(app, { NODE_ENV: nodeEnv }, silentLogger);
    await app.listen(0, '127.0.0.1');
    return app.getUrl();
  }

  afterEach(() => app.close());

  it.each<[string, string, number, AuthorizationContext | null]>([
    ['200', '/api/v1/permissions', 200, contextWith(['permissions:read'])],
    ['401', '/api/v1/permissions', 401, null],
    ['403', '/api/v1/permissions', 403, contextWith([])],
    ['200', '/health', 200, null],
    ['503', '/ready', 503, null],
    ['200', '/api/v1/openapi.json', 200, null],
    ['404', '/api/v1/no-existe', 404, null],
  ])(
    'responde %s en %s sin ETag ni 304 ante cualquier condicional',
    async (_label, path, status, context) => {
      const base = await start(context);
      const headers = { 'x-request-id': 'req-sintetico' };
      const reference = await send(`${base}${path}`, headers);
      const etag = expressEtag(reference.body);

      for (const method of ['GET', 'HEAD']) {
        for (const [label, conditional] of CONDITIONALS) {
          const res = await send(
            `${base}${path}`,
            { ...headers, ...conditional(etag) },
            method,
          );
          expect({
            method,
            label,
            status: res.status,
            etag: res.headers.etag,
            requestId: res.headers['x-request-id'],
            cacheControl: res.headers['cache-control'],
            body: res.body,
          }).toEqual({
            method,
            label,
            status,
            etag: undefined,
            requestId: 'req-sintetico',
            cacheControl: reference.headers['cache-control'],
            body: method === 'HEAD' ? '' : reference.body,
          });
        }
      }
    },
  );

  it('conserva no-store, envelope, versionado y sin X-Powered-By', async () => {
    const base = await start(null);
    const health = await send(`${base}/health`);
    expect(health.headers['cache-control']).toBe('no-store');
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect((await send(`${base}/permissions`)).status).toBe(404);

    // Identidad declarada por el cliente: se ignora y sigue en 401.
    const denied = await send(`${base}/api/v1/permissions`, {
      'x-request-id': 'req-sintetico',
      'if-none-match': '*',
      'x-user-id': 'usuario-inyectado',
      'x-permissions': 'permissions:read',
    });
    expect(denied.status).toBe(401);
    expect(JSON.parse(denied.body)).toMatchObject({
      error: { code: 'UNAUTHENTICATED', requestId: 'req-sintetico' },
    });
  });

  it('en producción openapi.json responde 404, también condicional', async () => {
    const base = await start(null, 'production');
    const res = await send(`${base}/api/v1/openapi.json`, {
      'if-none-match': '*',
    });
    expect(res.status).toBe(404);
  });
});
