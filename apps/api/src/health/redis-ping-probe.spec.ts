import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { RedisPingProbe } from './redis-ping-probe';
import type { RedisPingClient } from './redis-ping-probe';

const URL_SINTETICA = 'redis://:solo-prueba-unitaria@redis.internal:6380/2';

function fakeClient(overrides: Partial<RedisPingClient> = {}) {
  const client = {
    status: 'ready',
    connect: jest.fn(() => Promise.resolve()),
    ping: jest.fn(() => Promise.resolve('PONG')),
    disconnect: jest.fn(),
    on: jest.fn(),
    ...overrides,
  };
  let options: RedisOptions | undefined;
  const factory = (o: RedisOptions) => {
    options = o;
    return client;
  };
  return { client, factory, options: () => options };
}

describe('RedisPingProbe', () => {
  it('PING → PONG: resuelve y cierra la conexión', async () => {
    const { client, factory } = fakeClient();
    await expect(
      new RedisPingProbe(URL_SINTETICA, factory).check(
        new AbortController().signal,
      ),
    ).resolves.toBeUndefined();
    expect(client.ping).toHaveBeenCalled();
    expect(client.disconnect).toHaveBeenCalled();
    expect(client.on).toHaveBeenCalledWith('error', expect.any(Function));
  });

  it('conexión efímera sin reintentos ni cola offline', async () => {
    const { factory, options } = fakeClient();
    await new RedisPingProbe(URL_SINTETICA, factory).check(
      new AbortController().signal,
    );
    const o = options();
    expect(o).toMatchObject({
      host: 'redis.internal',
      port: 6380,
      db: 2,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
    });
    expect(o?.retryStrategy?.(1)).toBeNull();
  });

  it('Redis caído: rechaza y cierra la conexión', async () => {
    const { client, factory } = fakeClient({
      connect: jest.fn(() => Promise.reject(new Error('ECONNREFUSED'))),
    });
    await expect(
      new RedisPingProbe(URL_SINTETICA, factory).check(
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('respuesta inesperada a PING: rechaza', async () => {
    const { factory } = fakeClient({
      ping: jest.fn(() => Promise.resolve('NOPE')),
    });
    await expect(
      new RedisPingProbe(URL_SINTETICA, factory).check(
        new AbortController().signal,
      ),
    ).rejects.toThrow('unexpected reply');
  });

  it('al abortar (timeout) desconecta el cliente', () => {
    const { client, factory } = fakeClient({
      connect: jest.fn(() => new Promise<void>(() => undefined)),
    });
    const controller = new AbortController();
    void new RedisPingProbe(URL_SINTETICA, factory)
      .check(controller.signal)
      .catch(() => undefined);
    controller.abort();
    expect(client.disconnect).toHaveBeenCalled();
  });

  it('con ioredis real contra un puerto cerrado: rechaza sin quedar reintentando', async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    await new Promise<void>((r) => server.close(() => r()));

    await expect(
      new RedisPingProbe(
        `redis://:solo-prueba-unitaria@127.0.0.1:${port}/0`,
      ).check(new AbortController().signal),
    ).rejects.toThrow();
  });

  it('con ioredis real y Redis caído: no desconecta tras el cierre (dejaría un timer vivo)', async () => {
    let client: Redis | undefined;
    let disconnect: jest.SpyInstance | undefined;
    const probe = new RedisPingProbe('redis://127.0.0.1:1/0', (options) => {
      client = new Redis(options);
      disconnect = jest.spyOn(client, 'disconnect');
      return client;
    });
    await expect(probe.check(new AbortController().signal)).rejects.toThrow();
    expect(client?.status).toBe('end');
    expect(disconnect).not.toHaveBeenCalled();
  });
});
