import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HttpApiReadinessClient } from './http-api-readiness.client';
import type { FetchFn } from './http-api-readiness.client';

const ALL_DOWN = { api: 'down', database: 'down', redis: 'down' };
const REQUEST_ID = '8c1f0f2e-4b7a-4a51-9a3e-2d6f1c9e7b10';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

function setup(
  fetchImpl: FetchFn,
  apiInternalUrl = 'http://api.internal:3001',
) {
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const fetchFn = jest.fn(fetchImpl);
  const client = new HttpApiReadinessClient({
    apiInternalUrl,
    timeoutMs: 50,
    logger,
    fetch: fetchFn,
  });
  return { client, fetchFn, logger };
}

describe('HttpApiReadinessClient', () => {
  afterEach(() => jest.restoreAllMocks());

  it('API lista → api/database/redis up; reenvía X-Request-Id a GET /ready sin /api/v1', async () => {
    const { client, fetchFn } = setup(() =>
      Promise.resolve(
        json(200, { status: 'ready', checks: { database: 'up', redis: 'up' } }),
      ),
    );
    await expect(client.check(REQUEST_ID)).resolves.toEqual({
      api: 'up',
      database: 'up',
      redis: 'up',
    });
    const [url, init] = fetchFn.mock.calls[0];
    expect(url.toString()).toBe('http://api.internal:3001/ready');
    expect(init.headers).toMatchObject({ 'x-request-id': REQUEST_ID });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('respeta la ruta base de API_INTERNAL_URL', async () => {
    const { client, fetchFn } = setup(
      () =>
        Promise.resolve(json(200, { checks: { database: 'up', redis: 'up' } })),
      'http://api.internal:3001/interna/',
    );
    await client.check(undefined);
    expect(fetchFn.mock.calls[0][0].toString()).toBe(
      'http://api.internal:3001/interna/ready',
    );
  });

  it('API responde 503 con database down → api up, database down', async () => {
    const { client } = setup(() =>
      Promise.resolve(
        json(503, {
          status: 'not_ready',
          checks: { database: 'down', redis: 'up' },
        }),
      ),
    );
    await expect(client.check(REQUEST_ID)).resolves.toEqual({
      api: 'up',
      database: 'down',
      redis: 'up',
    });
  });

  it('API caída (error de red) → todo down; el log no lleva host ni mensaje original', async () => {
    const { client, logger } = setup(() =>
      Promise.reject(
        new TypeError('fetch failed: ECONNREFUSED api.internal:3001'),
      ),
    );
    await expect(client.check(REQUEST_ID)).resolves.toEqual(ALL_DOWN);
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).toContain('unreachable');
    expect(logged).not.toMatch(/api\.internal|ECONNREFUSED|3001/);
  });

  it('timeout de la API → todo down', async () => {
    const { client, logger } = setup(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'TimeoutError')),
          );
        }),
    );
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    await expect(client.check(REQUEST_ID)).resolves.toEqual(ALL_DOWN);
    expect(timeout.mock.calls).toEqual([[50]]);
    expect(JSON.stringify(logger.warn.mock.calls)).toContain('timeout');
  });

  it.each([
    [
      'estado inesperado (500)',
      json(500, { error: { code: 'INTERNAL_ERROR' } }),
    ],
    ['estado inesperado (404)', json(404, { error: { code: 'NOT_FOUND' } })],
    ['cuerpo no JSON', new Response('<html>', { status: 200 })],
    ['checks ausentes', json(200, { status: 'ready' })],
    [
      'valores fuera de la lista cerrada',
      json(200, { checks: { database: 'ok', redis: 'up' } }),
    ],
  ])('%s → todo down', async (_case, response) => {
    const { client } = setup(() => Promise.resolve(response));
    await expect(client.check(REQUEST_ID)).resolves.toEqual(ALL_DOWN);
  });

  it('solo copia up/down: campos extra de la API no llegan al Gateway', async () => {
    const { client } = setup(() =>
      Promise.resolve(
        json(200, {
          checks: { database: 'up', redis: 'up', host: 'db.internal' },
          version: '16.4',
        }),
      ),
    );
    await expect(client.check(REQUEST_ID)).resolves.toEqual({
      api: 'up',
      database: 'up',
      redis: 'up',
    });
  });

  describe('con fetch real', () => {
    let server: Server | undefined;
    afterEach(async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((r) => server!.close(() => r()));
        server = undefined;
      }
    });

    async function listen(handler: Parameters<typeof createServer>[1]) {
      server = createServer(handler);
      await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
      return (server.address() as AddressInfo).port;
    }

    it('API que acepta la conexión pero no responde → down dentro del timeout', async () => {
      const port = await listen(() => undefined);
      const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn() };
      const client = new HttpApiReadinessClient({
        apiInternalUrl: `http://127.0.0.1:${port}`,
        timeoutMs: 100,
        logger,
      });
      const timeout = jest.spyOn(AbortSignal, 'timeout');
      await expect(client.check(REQUEST_ID)).resolves.toEqual(ALL_DOWN);
      expect(timeout.mock.calls).toEqual([[100]]);
      // Lo que corta es ese plazo, no otro fallo.
      expect(JSON.stringify(logger.warn.mock.calls)).toContain('timeout');
    });

    it('API sin proceso escuchando → down', async () => {
      const port = await listen(() => undefined);
      server!.close();
      server = undefined;
      const client = new HttpApiReadinessClient({
        apiInternalUrl: `http://127.0.0.1:${port}`,
        timeoutMs: 500,
        logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn() },
      });
      await expect(client.check(REQUEST_ID)).resolves.toEqual(ALL_DOWN);
    });
  });
});
