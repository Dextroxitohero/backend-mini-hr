import { HttpErrorFilter, requestContextMiddleware } from '@app/common';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { applyApiVersioning } from '../openapi';

/** Sonda falsa: `check` como mock (propiedad), compatible con DependencyProbe. */
type FakeProbe = { check: jest.Mock };
import { HealthModule } from './health.module';

const up = (): FakeProbe => ({ check: jest.fn(() => Promise.resolve()) });
const failing = (): FakeProbe => ({
  check: jest.fn(() =>
    Promise.reject(
      new Error(
        'connect ECONNREFUSED db.internal:5432 password authentication',
      ),
    ),
  ),
});
const hanging = (): FakeProbe => ({
  check: jest.fn(() => new Promise<void>(() => undefined)),
});

const TIMEOUT_MS = 50;
const REQUEST_ID = '8c1f0f2e-4b7a-4a51-9a3e-2d6f1c9e7b10';

describe('API interna: GET /health y GET /ready', () => {
  let app: INestApplication;
  let base: string;
  const warn = jest.fn();
  const logger: LoggerService = {
    log: jest.fn(),
    error: jest.fn(),
    warn,
    debug: jest.fn(),
    verbose: jest.fn(),
    fatal: jest.fn(),
  };

  async function start(database: FakeProbe, redis: FakeProbe) {
    const moduleRef = await Test.createTestingModule({
      imports: [HealthModule.withProbes({ database, redis }, TIMEOUT_MS)],
    }).compile();
    app = moduleRef.createNestApplication({ logger });
    app.use(requestContextMiddleware(logger));
    applyApiVersioning(app);
    app.useGlobalFilters(new HttpErrorFilter(logger));
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  }

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { headers });

  afterEach(async () => {
    jest.restoreAllMocks();
    await app?.close();
    jest.clearAllMocks();
  });

  it('/health → 200 {status:ok} sin consultar dependencias, con X-Request-Id', async () => {
    const database = failing();
    const redis = failing();
    await start(database, redis);
    const res = await get('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(database.check).not.toHaveBeenCalled();
    expect(redis.check).not.toHaveBeenCalled();
  });

  it('/ready → 200 ready si PostgreSQL y Redis responden', async () => {
    await start(up(), up());
    const res = await get('/ready', { 'x-request-id': REQUEST_ID });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-request-id')).toBe(REQUEST_ID);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({
      status: 'ready',
      checks: { database: 'up', redis: 'up' },
    });
  });

  it('PostgreSQL caído → 503 not_ready con database down, sin filtrar el error', async () => {
    await start(failing(), up());
    const res = await get('/ready');
    expect(res.status).toBe(503);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      status: 'not_ready',
      checks: { database: 'down', redis: 'up' },
    });
    expect(text).not.toMatch(/db\.internal|ECONNREFUSED|password|5432/);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('database');
    expect(logged).not.toMatch(/db\.internal|ECONNREFUSED|password/);
  });

  it('Redis que no responde (timeout) → 503 con redis down', async () => {
    await start(up(), hanging());
    const timers = jest.spyOn(global, 'setTimeout');
    const res = await get('/ready');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      status: 'not_ready',
      checks: { database: 'up', redis: 'down' },
    });
    // El plazo es el configurado; que se cumpla lo prueba `run-probe.spec.ts`.
    expect(timers).toHaveBeenCalledWith(expect.any(Function), TIMEOUT_MS);
    expect(JSON.stringify(warn.mock.calls)).toContain('timeout');
  });

  it('sin caché: cada /ready vuelve a consultar las dependencias', async () => {
    const database = up();
    await start(database, up());
    await get('/ready');
    await get('/ready');
    expect(database.check).toHaveBeenCalledTimes(2);
  });

  it('/health y /ready no llevan prefijo /api/v1', async () => {
    await start(up(), up());
    for (const path of ['/api/v1/health', '/api/v1/ready']) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  });
});
