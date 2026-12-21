import type { DependencyProbe } from './dependency-probe';
import { runProbe } from './run-probe';

const probe = (check: DependencyProbe['check']): DependencyProbe => ({ check });

describe('runProbe', () => {
  it('up si la sonda resuelve a tiempo', async () => {
    const onFailure = jest.fn();
    await expect(
      runProbe(
        probe(() => Promise.resolve()),
        100,
        onFailure,
      ),
    ).resolves.toBe('up');
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('down con motivo genérico si la sonda rechaza (no propaga el error)', async () => {
    const onFailure = jest.fn();
    let signal: AbortSignal | undefined;
    await expect(
      runProbe(
        probe((s) => {
          signal = s;
          return Promise.reject(new Error('connect ECONNREFUSED db.internal'));
        }),
        100,
        onFailure,
      ),
    ).resolves.toBe('down');
    expect(onFailure).toHaveBeenCalledWith('error');
    expect(signal?.aborted).toBe(true);
  });

  it('down si la sonda lanza de forma síncrona', async () => {
    await expect(
      runProbe(
        probe(() => {
          throw new Error('boom');
        }),
        100,
      ),
    ).resolves.toBe('down');
  });

  it('timeout: down y aborta la señal para que la sonda cierre su conexión', async () => {
    const onFailure = jest.fn();
    let signal: AbortSignal | undefined;
    const started = Date.now();
    const state = await runProbe(
      probe((s) => {
        signal = s;
        return new Promise<void>(() => undefined);
      }),
      50,
      onFailure,
    );
    expect(state).toBe('down');
    expect(onFailure).toHaveBeenCalledWith('timeout');
    expect(signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('un rechazo tardío tras el timeout no queda sin manejar', async () => {
    let rejectLate: ((e: Error) => void) | undefined;
    const state = await runProbe(
      probe(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectLate = reject;
          }),
      ),
      20,
    );
    expect(state).toBe('down');
    rejectLate?.(new Error('late'));
    await new Promise((r) => setImmediate(r));
  });
});
