import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NextFunction, Request, Response } from 'express';

/**
 * Tiempo máximo que una conexión sigue abierta por un cuerpo que el Gateway ya
 * no necesita, incluido el margen de cierre. Da ocasión a un cliente normal de
 * terminar la subida y reutilizar la conexión, sin dejar que otro la retenga
 * hasta el `requestTimeout` de Node (300 s). Es fijo a propósito: no depende
 * del ambiente.
 */
export const DISCARD_TIMEOUT_MS = 5_000;

/**
 * Margen entre cerrar el lado de escritura y destruir el socket. Destruirlo con
 * datos sin leer provoca un RST que puede hacer perder la respuesta: el cliente
 * necesita un momento para leerla y ver el cierre. Forma parte de
 * `DISCARD_TIMEOUT_MS`, no se suma.
 */
export const CLOSE_GRACE_MS = 1_000;

/**
 * Deja de leer el cuerpo y cierra la conexión cuando la respuesta se haya
 * enviado: fin de escritura, `CLOSE_GRACE_MS` de margen y `destroy`. Si las
 * cabeceras no han salido, anuncia el cierre con `Connection: close`.
 */
export function closeAfterResponse(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  // Tras `finish`, `res` ya no tiene socket.
  const { socket } = req;
  req.pause();
  // Marca el cuerpo como consumido: si no, Node lo lee entero al responder.
  req.read(0);

  const close = (): void => {
    if (socket.destroyed) return;
    const timer = setTimeout(() => socket.destroy(), CLOSE_GRACE_MS);
    socket.once('close', () => clearTimeout(timer));
    socket.end();
  };
  if (res.writableFinished) {
    close();
    return;
  }
  if (!res.headersSent) res.setHeader('Connection', 'close');
  // Con `Connection: close`, Node llama a `destroySoon` al terminar la
  // respuesta y destruye el socket sin margen. Del cierre se encarga `close`.
  socket.destroySoon = () => undefined;
  res.once('finish', close);
}

/**
 * Lee y descarta lo que quede del cuerpo de la petición para que la conexión
 * keep-alive sirva para la siguiente.
 *
 * El descarte tiene tope: `maxBytes` adicionales o `DISCARD_TIMEOUT_MS`, lo que
 * ocurra antes. Al superarlo se cierra la conexión (`closeAfterResponse`). Nada
 * se acumula en memoria.
 *
 * Límite conocido: si el cuerpo es chunked y lo que falta supera el tope, la
 * respuesta puede haber salido ya sin `Connection: close` y la siguiente petición
 * del cliente falla. Al responder no se puede distinguir de un cuerpo chunked que
 * sí cabe: si lo recibido ya superara el máximo, sería un 413. Anunciar siempre
 * el cierre rompería el keep-alive de los que caben, y esperar al final del
 * cuerpo retrasaría la respuesta hasta el tope de tiempo.
 *
 * Llamar una sola vez por petición y sin otro consumidor de `req` conectado.
 */
export function discardBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
): void {
  if (req.readableEnded || req.destroyed) return;

  // `req` puede no emitir `close` si la respuesta ya terminó; el socket sí.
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
    closeAfterResponse(req, res);
  };
  const onData = (chunk: Buffer): void => {
    discarded += chunk.length;
    if (discarded > maxBytes) giveUp();
  };

  const timer = setTimeout(giveUp, DISCARD_TIMEOUT_MS - CLOSE_GRACE_MS);
  req.on('end', stop);
  socket.on('close', stop);
  req.on('data', onData);
  req.resume();
}

/**
 * Para respuestas del propio Gateway que no usan el cuerpo. Si `Content-Length`
 * ya dice que no cabe en `maxBytes`, no lo lee y anuncia el cierre; si no, lo
 * descarta con tope. Sin cuerpo no hace nada.
 */
export function discardUnusedBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number,
): void {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (req.headers['transfer-encoding'] === undefined && declared === 0) return;
  if (declared > maxBytes) closeAfterResponse(req, res);
  else discardBody(req, res, maxBytes);
}

/**
 * Middleware para lo que el proxy no reenvía (health, ready y el 404 de Nest):
 * ninguna de esas rutas lee el cuerpo. Una que lo necesite debe ir antes.
 */
export function unusedBodyDiscarder(maxBytes: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    discardUnusedBody(req, res, maxBytes);
    next();
  };
}
