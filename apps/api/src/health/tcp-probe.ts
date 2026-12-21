import { connect } from 'node:net';
import type { Socket } from 'node:net';
import type { DependencyProbe } from './dependency-probe';

export type SocketConnectFn = (options: {
  host: string;
  port: number;
}) => Socket;

/**
 * Sonda mínima: abre una conexión TCP al host:puerto y la cierra en cuanto
 * conecta. Demuestra que el servicio escucha, no que acepte credenciales ni
 * consultas. Para PostgreSQL es provisional: el `SELECT 1` real con el
 * cliente de datos llega con BE-01-006 (ADR-005), detrás del mismo puerto.
 */
export class TcpConnectProbe implements DependencyProbe {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly connectFn: SocketConnectFn = connect,
  ) {}

  check(signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('aborted'));
        return;
      }
      const socket = this.connectFn({ host: this.host, port: this.port });
      const finish = (error?: Error): void => {
        signal.removeEventListener('abort', onAbort);
        socket.destroy();
        if (error) reject(error);
        else resolve();
      };
      const onAbort = (): void => finish(new Error('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      socket.once('connect', () => finish());
      // `on` (no `once`): ningún error tardío del socket queda sin manejar.
      socket.on('error', (error) => finish(error));
    });
  }
}

/**
 * Crea la sonda TCP desde una URL de conexión (p. ej. `DATABASE_URL`). Solo
 * usa host y puerto; las credenciales de la URL no salen de aquí.
 */
export function tcpProbeFromUrl(
  connectionUrl: string,
  defaultPort: number,
  connectFn?: SocketConnectFn,
): TcpConnectProbe {
  const parsed = new URL(connectionUrl);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = parsed.port === '' ? defaultPort : Number(parsed.port);
  return new TcpConnectProbe(host, port, connectFn);
}
