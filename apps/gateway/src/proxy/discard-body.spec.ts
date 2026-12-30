import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import { DISCARD_TIMEOUT_MS, discardBody } from './discard-body';

const MAX_BYTES = 16;

function setup() {
  const socket = new PassThrough();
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
  return { socket, req, res, start };
}

const tick = () => new Promise((r) => setImmediate(r));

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
    expect(t.socket.destroyed).toBe(true);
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
    expect(t.socket.destroyed).toBe(true);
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
