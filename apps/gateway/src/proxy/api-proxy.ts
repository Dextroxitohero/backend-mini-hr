import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import { AppException } from '@app/common';
import type { LoggerService } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  closeAfterResponse,
  discardBody,
  discardUnusedBody,
} from './discard-body';
import {
  buildClientResponseHeaders,
  buildUpstreamHeaders,
} from './forwarding-headers';
import { resolveUpstreamPath } from './upstream-path';

export type UpstreamRequestFn = (
  url: URL,
  options: RequestOptions,
  onResponse: (res: IncomingMessage) => void,
) => ClientRequest;

export interface ApiProxyOptions {
  /** `API_INTERNAL_URL` validada por `@app/config`. */
  readonly target: string;
  readonly timeoutMs: number;
  readonly maxBodyBytes: number;
  readonly logger: LoggerService;
  /** Inyectable para pruebas; por defecto http/https de Node. */
  readonly request?: UpstreamRequestFn;
}

const defaultRequest: UpstreamRequestFn = (url, options, onResponse) =>
  url.protocol === 'https:'
    ? httpsRequest(url, options, onResponse)
    : httpRequest(url, options, onResponse);

class BodyTooLargeError extends Error {}

/** Cuenta bytes del cuerpo y corta al superar el límite. */
class BodyLimit extends Transform {
  private seen = 0;
  constructor(private readonly limit: number) {
    super();
  }
  override _transform(
    chunk: Buffer,
    _enc: BufferEncoding,
    done: TransformCallback,
  ): void {
    this.seen += chunk.length;
    if (this.seen > this.limit) {
      done(new BodyTooLargeError());
      return;
    }
    done(null, chunk);
  }
}

/**
 * Middleware Express del Gateway: reenvía `/api/v1/*` y los webhooks declarados a
 * la API interna en streaming, sin parsear ni cambiar el cuerpo (la firma de un
 * webhook depende de sus bytes). El resto pasa al siguiente handler
 * (health/ready, 404).
 *
 * Errores (se entregan con `next(err)` al filtro global → envelope):
 * - ruta que escapa del prefijo → 400 BAD_REQUEST;
 * - cuerpo mayor a `maxBodyBytes` → 413 PAYLOAD_TOO_LARGE;
 * - API interna caída, error de red o inactividad > `timeoutMs` → 502 UPSTREAM_ERROR;
 * - `304` de la API interna (no hay condicionales que lo justifiquen) → 502 UPSTREAM_ERROR.
 *
 * Si la petición se resuelve antes de que el cliente termine de subir el cuerpo
 * (error del Gateway, fallo de la API interna o respuesta de esta sin leerlo
 * entero, cierre o no su conexión), el resto se descarta con tope: ver
 * `discardBody`. Sin eso, la conexión keep-alive queda bloqueada y la siguiente
 * petición se cuelga. El 413 no descarta: responde `Connection: close` y cierra
 * con margen (`closeAfterResponse`).
 *
 * Si la API interna se queda inactiva `timeoutMs` con la respuesta a medias, ya
 * no cabe un 502: se registra y se cortan las dos conexiones, para que el
 * cliente vea una respuesta truncada en vez de esperar.
 */
export function createApiProxy(options: ApiProxyOptions) {
  const base = new URL(options.target);
  const basePath = base.pathname.replace(/\/$/, '');
  const send = options.request ?? defaultRequest;

  return (req: Request, res: Response, next: NextFunction): void => {
    const resolved = resolveUpstreamPath(req.originalUrl);
    if (resolved.kind === 'not-proxied') {
      next();
      return;
    }
    if (resolved.kind === 'invalid') {
      discardUnusedBody(req, res, options.maxBodyBytes);
      next(new AppException('BAD_REQUEST'));
      return;
    }

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > options.maxBodyBytes) {
      // Ya se sabe que no cabe: no se lee, y se anuncia el cierre para que el
      // cliente no reutilice la conexión.
      closeAfterResponse(req, res);
      next(new AppException('PAYLOAD_TOO_LARGE'));
      return;
    }

    const requestId = String(req.headers['x-request-id']);
    const url = new URL(`${basePath}${resolved.pathAndQuery}`, base);
    const headers = buildUpstreamHeaders(req.headers, {
      requestId,
      clientIp: req.ip,
      protocol: req.protocol,
      host: req.headers.host,
    });

    const limit = new BodyLimit(options.maxBodyBytes);
    let discarding = false;
    const drain = (): void => {
      if (discarding) return;
      discarding = true;
      req.unpipe(limit);
      discardBody(req, res, options.maxBodyBytes);
    };

    const logFailure = (msg: string, reason: string): void => {
      options.logger.error(
        { msg, method: req.method, path: url.pathname, reason },
        'ApiProxy',
      );
    };

    let settled = false;
    const fail = (error: AppException, cause?: Error): void => {
      if (settled) return;
      settled = true;
      upstream.destroy();
      drain();
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (cause !== undefined && error.code === 'UPSTREAM_ERROR') {
        logFailure('upstream request failed', cause.message);
      }
      next(error);
    };

    // Vigila la inactividad (no la duración) con la respuesta ya empezada. Usa el
    // socket porque `ClientRequest` solo avisa del primer timeout, y hay que
    // seguir midiendo después de esperar a un cliente lento.
    const watchStall = (): void => {
      const { socket } = upstream;
      if (!socket) return;
      const onTimeout = (): void => {
        // Es el cliente quien no lee: la API está en pausa por él.
        if (res.writableNeedDrain) return;
        logFailure('upstream response stalled', 'timeout');
        upstream.destroy();
        res.destroy();
      };
      const rearm = (): void => {
        socket.setTimeout(options.timeoutMs);
      };
      socket.on('timeout', onTimeout);
      res.on('drain', rearm);
      // `close` llega antes de que el socket vuelva al pool.
      upstream.once('close', () => {
        socket.off('timeout', onTimeout);
        res.off('drain', rearm);
      });
    };

    const upstream = send(
      url,
      { method: req.method, headers },
      (upstreamRes) => {
        if (settled) {
          upstreamRes.resume();
          return;
        }
        if (upstreamRes.statusCode === 304) {
          upstreamRes.resume();
          fail(new AppException('UPSTREAM_ERROR'), new Error('unexpected 304'));
          return;
        }
        settled = true;
        res.writeHead(
          upstreamRes.statusCode ?? 502,
          buildClientResponseHeaders(upstreamRes.headers, requestId),
        );
        upstreamRes.pipe(res);
        watchStall();
        upstreamRes.on('error', () => res.destroy());
        // La API ya respondió: lo que falte del cuerpo no le sirve. Si no lo
        // leyó, `pipe` esperaría un `drain` que no llega. Su conexión queda a
        // media petición y no se puede reutilizar.
        upstreamRes.on('end', () => {
          if (!upstream.writableFinished) upstream.destroy();
          drain();
        });
      },
    );

    upstream.setTimeout(options.timeoutMs, () =>
      fail(new AppException('UPSTREAM_ERROR'), new Error('timeout')),
    );
    upstream.on('error', (error) =>
      fail(new AppException('UPSTREAM_ERROR'), error),
    );
    // Si el cliente se va antes de terminar, no dejar la petición interna viva.
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });

    limit.on('error', (error) => {
      if (error instanceof BodyTooLargeError) {
        if (!settled) {
          // Sin `Content-Length` no se sabe cuánto falta: igual que arriba, se
          // anuncia el cierre en vez de prometer una conexión que quizá se corte.
          discarding = true;
          req.unpipe(limit);
          closeAfterResponse(req, res);
        }
        drain();
        fail(new AppException('PAYLOAD_TOO_LARGE'));
      } else {
        fail(new AppException('BAD_REQUEST'));
      }
    });
    req.pipe(limit).pipe(upstream);
  };
}
