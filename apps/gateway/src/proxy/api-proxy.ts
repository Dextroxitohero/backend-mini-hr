import { request as httpRequest } from 'node:http';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';
import { AppException } from '@app/common';
import type { LoggerService } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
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
 * Middleware Express del Gateway: reenvía `/api/v1/*` a la API interna en
 * streaming (sin parsear el cuerpo). Fuera de `/api/v1` pasa al siguiente
 * handler (health/ready, 404).
 *
 * Errores (se entregan con `next(err)` al filtro global → envelope):
 * - ruta que escapa del prefijo → 400 BAD_REQUEST;
 * - cuerpo mayor a `maxBodyBytes` → 413 PAYLOAD_TOO_LARGE;
 * - API interna caída, error de red o inactividad > `timeoutMs` → 502 UPSTREAM_ERROR;
 * - `304` de la API interna (no hay condicionales que lo justifiquen) → 502 UPSTREAM_ERROR.
 *
 * Si la API interna deja de leer antes de que el cliente termine de subir el
 * cuerpo, el resto se lee y se descarta: sin eso, la conexión keep-alive queda
 * bloqueada y la siguiente petición se cuelga. Se prefiere a `Connection: close`
 * porque cerrar con datos sin leer provoca un RST que puede hacer perder el 502.
 * Nada se acumula en memoria y el `requestTimeout` de Node acota la duración.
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
      next(new AppException('BAD_REQUEST'));
      return;
    }

    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > options.maxBodyBytes) {
      req.resume();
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
    const drain = (): void => {
      req.unpipe(limit);
      req.resume();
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
        options.logger.error(
          {
            msg: 'upstream request failed',
            method: req.method,
            path: url.pathname,
            reason: cause.message,
          },
          'ApiProxy',
        );
      }
      next(error);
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
        upstreamRes.on('error', () => res.destroy());
      },
    );

    upstream.setTimeout(options.timeoutMs, () =>
      fail(new AppException('UPSTREAM_ERROR'), new Error('timeout')),
    );
    upstream.on('error', (error) =>
      fail(new AppException('UPSTREAM_ERROR'), error),
    );
    // También si respondió antes de leer todo el cuerpo y cerró la conexión:
    // `fail` ya no actúa. Tras una petición completa no tiene efecto.
    upstream.on('close', drain);
    // Si el cliente se va antes de terminar, no dejar la petición interna viva.
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });

    limit.on('error', (error) => {
      drain();
      if (error instanceof BodyTooLargeError) {
        fail(new AppException('PAYLOAD_TOO_LARGE'));
      } else {
        fail(new AppException('BAD_REQUEST'));
      }
    });
    req.pipe(limit).pipe(upstream);
  };
}
