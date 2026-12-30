import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Tiempo máximo que el Gateway sigue leyendo un cuerpo que ya no necesita.
 * Da margen a un cliente normal para terminar la subida y reutilizar la
 * conexión, sin dejar que otro la retenga hasta el `requestTimeout` de Node
 * (300 s). Es fijo a propósito: no depende del ambiente.
 */
export const DISCARD_TIMEOUT_MS = 5_000;

/**
 * Lee y descarta lo que quede del cuerpo de la petición para que la conexión
 * keep-alive sirva para la siguiente. Se prefiere a cerrar de inmediato porque
 * cerrar con datos sin leer provoca un RST que puede hacer perder la respuesta.
 *
 * El descarte tiene tope: `maxBytes` adicionales o `DISCARD_TIMEOUT_MS`, lo que
 * ocurra antes. Al superarlo se deja de leer y se cierra la conexión, siempre
 * después de enviar la respuesta. Nada se acumula en memoria.
 *
 * Llamar una sola vez por petición y sin otro consumidor de `req` conectado.
 */
export function discardBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
): void {
  if (req.readableEnded || req.destroyed) return;

  // Tras `finish`, `res` ya no tiene socket y `req` puede no emitir `close`.
  const { socket } = req;
  let discarded = 0;

  const stop = (): void => {
    clearTimeout(timer);
    req.off('data', onData);
    req.off('end', stop);
    socket.off('close', stop);
  };
  const giveUp = (): void => {
    stop();
    req.pause();
    if (res.writableFinished) {
      socket.destroy();
      return;
    }
    if (!res.headersSent) res.setHeader('Connection', 'close');
    res.once('finish', () => socket.destroy());
  };
  const onData = (chunk: Buffer): void => {
    discarded += chunk.length;
    if (discarded > maxBytes) giveUp();
  };

  const timer = setTimeout(giveUp, DISCARD_TIMEOUT_MS);
  req.on('end', stop);
  socket.on('close', stop);
  req.on('data', onData);
  req.resume();
}
