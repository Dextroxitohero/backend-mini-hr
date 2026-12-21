import type {
  CheckState,
  DependencyProbe,
  ProbeFailure,
} from './dependency-probe';

/**
 * Ejecuta una comprobación con timeout. Nunca rechaza:
 * - resuelve `'up'` si la sonda responde antes de `timeoutMs`;
 * - resuelve `'down'` si la sonda rechaza o lanza, o si se agota el tiempo
 *   (en ese caso aborta la señal para que la sonda cierre su conexión).
 *
 * `onFailure` recibe solo un motivo genérico, nunca el error original (puede
 * contener hostnames o mensajes de la dependencia).
 */
export async function runProbe(
  probe: DependencyProbe,
  timeoutMs: number,
  onFailure?: (reason: ProbeFailure) => void,
): Promise<CheckState> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });

  try {
    const outcome = await Promise.race([
      probe.check(controller.signal).then(() => 'up' as const),
      timedOut,
    ]);
    if (outcome === 'up') return 'up';
    controller.abort();
    onFailure?.('timeout');
    return 'down';
  } catch {
    controller.abort();
    onFailure?.('error');
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}
