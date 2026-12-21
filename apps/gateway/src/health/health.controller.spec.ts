import { HttpErrorFilter, requestContextMiddleware } from '@app/common';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { HealthModule } from './health.module';
import type { GatewayChecks } from './readiness.types';

const REQUEST_ID = '8c1f0f2e-4b7a-4a51-9a3e-2d6f1c9e7b10';

describe('Gateway: GET /health y GET /ready (contracts/API.md §8)', () => {
  let app: INestApplication;
  let base: string;
  const logger: LoggerService = {
    log: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  };

  async function start(checks: () => Promise<GatewayChecks>) {
    const client: { check: jest.Mock } = {
      check: jest.fn(checks),
    };
    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule.withClient(client)],
    }).compile();
    app = moduleRef.createNestApplication({ logger, bodyParser: false });
    app.use(requestContextMiddleware(logger));
    app.useGlobalFilters(new HttpErrorFilter(logger));
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
    return client;
  }

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers });

  afterEach(async () => {
    await app?.close();
  });

  it('/health → 200 {"status":"ok"} sin consultar la API interna', async () => {
    const client = await start(() => Promise.reject(new Error('no')));
    const res = await get('/health', { 'x-request-id': REQUEST_ID });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"status":"ok"}');
    expect(res.headers.get('x-request-id')).toBe(REQUEST_ID);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(client.check).not.toHaveBeenCalled();
  });

  it('/ready → 200 con el cuerpo exacto si todo está up; pasa el X-Request-Id', async () => {
    const client = await start(() =>
      Promise.resolve({ api: 'up', database: 'up', redis: 'up' }),
    );
    const res = await get('/ready', { 'x-request-id': REQUEST_ID });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe(REQUEST_ID);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      status: 'ready',
      checks: { api: 'up', database: 'up', redis: 'up' },
    });
    expect(client.check).toHaveBeenCalledWith(REQUEST_ID);
  });

  it('dependencia caída → 503 not_ready con database down (cuerpo de readiness, no envelope)', async () => {
    await start(() =>
      Promise.resolve({ api: 'up', database: 'down', redis: 'up' }),
    );
    const res = await get('/ready');
    expect(res.status).toBe(503);
    const requestId = res.headers.get('x-request-id');
    expect(requestId).toBeTruthy();
    expect(await res.json()).toEqual({
      status: 'not_ready',
      checks: { api: 'up', database: 'down', redis: 'up' },
    });
  });

  it('API interna caída → 503 con api down (y database/redis down: desconocidos)', async () => {
    await start(() =>
      Promise.resolve({ api: 'down', database: 'down', redis: 'down' }),
    );
    const res = await get('/ready');
    expect(res.status).toBe(503);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(await res.json()).toEqual({
      status: 'not_ready',
      checks: { api: 'down', database: 'down', redis: 'down' },
    });
  });

  it('un X-Request-Id inválido del cliente se reemplaza y es el que se usa', async () => {
    const client = await start(() =>
      Promise.resolve({ api: 'up', database: 'up', redis: 'up' }),
    );
    const res = await get('/ready', { 'x-request-id': 'no válido <script>' });
    const requestId = res.headers.get('x-request-id');
    expect(requestId).not.toBe('no válido <script>');
    expect(client.check).toHaveBeenCalledWith(requestId);
  });
});
