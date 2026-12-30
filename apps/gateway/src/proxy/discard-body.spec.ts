import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import {
  CLOSE_GRACE_MS,
  closeAfterResponse,
  DISCARD_TIMEOUT_MS,
  discardBody,
} from './discard-body';

const MAX_BYTES = 16;

function setup() {
  const socket = Object.assign(new PassThrough(), {
    destroySoon: jest.fn(),
  });
  const req = Object.assign(new PassThrough(), { socket });
  const res = Object.assign(new PassThrough(), {
    headersSent: false,
    setHeader: jest.fn(),
  });
  res.resume();
  const start = () =>
    discardBody(
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse,
      MAX_BYTES,
    );
  const close = () =>
    closeAfterResponse(
      req as unknown as IncomingMessage,
      res as unknown as ServerResponse,
    );
  return { socket, req, res, start, close };
}

const tick = () => new Promise((r) => setImmediate(r));

/** Fin de escritura ya enviado; `destroy` solo tras el margen. */
function expectGracefulClose(socket: PassThrough): void {
  expect(socket.writableEnded).toBe(true);
  jest.advanceTimersByTime(CLOSE_GRACE_MS - 1);
  expect(socket.destroyed).toBe(false);
  jest.advanceTimersByTime(1);
  expect(socket.destroyed).toBe(true);
}

describe('discardBody', () => {
  beforeEach(() =>
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }),
  );
  afterEach(() => jest.useRealTimers());

  it('un cuerpo que llega justo al tope no cierra la conexión', async () => {
    const t = setup();
    t.start();
    t.res.end();
    t.req.end('x'.repeat(MAX_BYTES));
    await tick();

    expect(t.req.readableEnded).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    expect(t.socket.listenerCount('close')).toBe(0);
    expect(t.socket.destroyed).toBe(false);
  });

  it('sin cabeceras enviadas: anuncia el cierre y espera a la respuesta', async () => {
    const t = setup();
    t.start();
    t.req.write('x'.repeat(MAX_BYTES + 1));
    await tick();

    expect(t.res.setHeader).toHaveBeenCalledWith('Connection', 'close');
    expect(t.req.isPaused()).toBe(true);
    expect(t.socket.destroyed).toBe(false);

    t.res.end();
    await tick();
    expectGracefulClose(t.socket);
  });

  it('con la respuesta a medias: espera a que termine y cierra', async () => {
    const t = setup();
    t.res.headersSent = true;
    t.start();
    jest.advanceTimersByTime(DISCARD_TIMEOUT_MS);
    expect(t.res.setHeader).not.toHaveBeenCalled();
    expect(t.socket.destroyed).toBe(false);

    t.res.end();
    await tick();
    expectGracefulClose(t.socket);
  });

  it('closeAfterResponse: el destroySoon de Node no se salta el margen', async () => {
    const t = setup();
    const { destroySoon } = t.socket;
    t.close();
    t.res.end();
    t.socket.destroySoon();
    await tick();
    expect(destroySoon).not.toHaveBeenCalled();
    expectGracefulClose(t.socket);
  });

  it('closeAfterResponse: si el cliente cierra antes, no deja el temporizador vivo', async () => {
    const t = setup();
    t.close();
    t.res.end();
    await tick();
    expect(jest.getTimerCount()).toBe(1);
    t.socket.destroy();
    await tick();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('si el cliente se va, no deja el temporizador vivo', async () => {
    const t = setup();
    t.start();
    t.socket.destroy();
    await tick();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('sin cuerpo pendiente no hace nada', async () => {
    const t = setup();
    t.req.resume();
    t.req.end();
    await tick();
    t.start();
    expect(jest.getTimerCount()).toBe(0);
  });
});
