import { EventEmitter } from 'node:events';
import { createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { TcpConnectProbe, tcpProbeFromUrl } from './tcp-probe';
import type { SocketConnectFn } from './tcp-probe';

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    );
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** Puerto que acaba de quedar libre: conectar ahí da ECONNREFUSED. */
async function closedPort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await close(server);
  return port;
}

function fakeSocket() {
  const socket = Object.assign(new EventEmitter(), {
    destroy: jest.fn(),
  });
  const connectFn = jest.fn(() => socket as unknown as Socket);
  return {
    socket,
    connectFn: connectFn as unknown as SocketConnectFn & jest.Mock,
  };
}

describe('TcpConnectProbe', () => {
  it('resuelve si el puerto acepta conexiones y cierra el socket', async () => {
    let serverSideClosed!: () => void;
    const closed = new Promise<void>((r) => (serverSideClosed = r));
    const server = createServer((socket) => {
      socket.on('error', () => undefined);
      socket.on('close', () => serverSideClosed());
    });
    const port = await listen(server);
    try {
      await expect(
        new TcpConnectProbe('127.0.0.1', port).check(
          new AbortController().signal,
        ),
      ).resolves.toBeUndefined();
      // El servidor ve cerrarse la conexión: la sonda no deja sockets abiertos.
      await expect(closed).resolves.toBeUndefined();
    } finally {
      await close(server);
    }
  });

  it('rechaza si nadie escucha (dependencia caída)', async () => {
    const port = await closedPort();
    await expect(
      new TcpConnectProbe('127.0.0.1', port).check(
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });

  it('al abortar (timeout) destruye el socket y rechaza', async () => {
    const { socket, connectFn } = fakeSocket();
    const controller = new AbortController();
    const pending = new TcpConnectProbe('db', 5432, connectFn).check(
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toThrow('aborted');
    expect(socket.destroy).toHaveBeenCalled();
    // Un error tardío del socket ya destruido no lanza.
    expect(() => socket.emit('error', new Error('late'))).not.toThrow();
  });

  it('con la señal ya abortada no abre conexión', async () => {
    const { connectFn } = fakeSocket();
    const controller = new AbortController();
    controller.abort();
    await expect(
      new TcpConnectProbe('db', 5432, connectFn).check(controller.signal),
    ).rejects.toThrow('aborted');
    expect(connectFn).not.toHaveBeenCalled();
  });
});

describe('tcpProbeFromUrl', () => {
  it('usa solo host y puerto (default si falta); IPv6 sin corchetes', async () => {
    for (const [url, host, port] of [
      ['postgresql://u:p@db.internal:6543/x', 'db.internal', 6543],
      ['postgres://u:p@db.internal/x', 'db.internal', 5432],
      ['postgresql://u:p@[::1]:5433/x', '::1', 5433],
    ] as const) {
      const { socket, connectFn } = fakeSocket();
      const pending = tcpProbeFromUrl(url, 5432, connectFn).check(
        new AbortController().signal,
      );
      socket.emit('connect');
      await pending;
      expect(connectFn).toHaveBeenCalledWith({ host, port });
    }
  });
});
