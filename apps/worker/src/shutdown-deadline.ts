import { ShutdownSignal } from '@nestjs/common';
import type { LoggerService } from '@nestjs/common';

type ProcessLike = Pick<NodeJS.Process, 'exit' | 'once'>;

export interface ShutdownDeadlineOptions {
  /** `WORKER_SHUTDOWN_TIMEOUT_MS`. */
  readonly timeoutMs: number;
  readonly logger: Pick<LoggerService, 'warn'>;
  /** Doble para pruebas; por defecto, el proceso real. */
  readonly process?: ProcessLike;
}

/**
 * Acota el cierre del Worker (BE-01-FIX-05). Complementa a
 * `app.enableShutdownHooks()`: Nest cierra Workers y colas al recibir la señal
 * y, si acaba, termina el proceso reenviándosela. Con Redis caído `close()` de
 * BullMQ no se resuelve nunca; al vencer `timeoutMs` se registra un aviso y se
 * sale con código 1.
 *
 * Los jobs que sigan en curso quedan en `active` y BullMQ los recupera como
 * stalled: es lo mismo que haría el `SIGKILL` de la plataforma.
 *
 * `once`: al reenviar Nest la señal ya no debe quedar ningún listener, o el
 * proceso no moriría. El temporizador empieza con la primera señal; las
 * siguientes no lo reinician.
 */
export function armShutdownDeadline(options: ShutdownDeadlineOptions): void {
  const target = options.process ?? process;
  let timer: NodeJS.Timeout | undefined;

  const start = (signal: string): void => {
    timer ??= setTimeout(() => {
      try {
        options.logger.warn(
          {
            msg: 'El cierre del Worker superó el tiempo máximo; se fuerza la salida',
            signal,
            timeoutMs: options.timeoutMs,
          },
          'Shutdown',
        );
      } finally {
        target.exit(1);
      }
    }, options.timeoutMs);
  };
  for (const signal of Object.values(ShutdownSignal)) {
    target.once(signal, () => start(signal));
  }
}
