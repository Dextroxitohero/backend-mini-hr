import type { LoggerService } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  REQUEST_ID_HEADER,
  RequestContext,
  resolveRequestId,
} from './request-context';

/**
 * Middleware Express (registrar con `app.use` antes que todo):
 * - resuelve `X-Request-Id` (lo acepta si es válido; si no, genera uno),
 * - lo devuelve en la respuesta y lo deja en `RequestContext` para logs,
 * - registra una línea de acceso al terminar (sin query string ni cuerpo).
 */
export function requestContextMiddleware(
  logger: LoggerService,
  now: () => number = () => performance.now(),
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requestId = resolveRequestId(req.headers['x-request-id']);
    // La petición se reescribe para que capas siguientes (y el proxy del
    // Gateway en BE-01-003) vean el id normalizado.
    req.headers['x-request-id'] = requestId;
    res.setHeader(REQUEST_ID_HEADER, requestId);
    const started = now();

    RequestContext.run({ requestId }, () => {
      // Con pipelining HTTP/1.1, Node emite `finish` en el contexto de la
      // respuesta anterior de la conexión: aquí se restaura el propio.
      res.on('finish', () => {
        RequestContext.run({ requestId }, () => {
          logger.log(
            {
              msg: 'request completed',
              method: req.method,
              path: req.path,
              status: res.statusCode,
              durationMs: Math.round((now() - started) * 10) / 10,
            },
            'Http',
          );
        });
      });
      next();
    });
  };
}
