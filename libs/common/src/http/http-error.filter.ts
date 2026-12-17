import { Catch, HttpException } from '@nestjs/common';
import type {
  ArgumentsHost,
  ExceptionFilter,
  LoggerService,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { DateTimePolicyError } from '../datetime';
import { AppException } from './app-exception';
import type { ErrorDetail, ErrorEnvelope } from './app-exception';
import { ERROR_CATALOG, codeForStatus } from './error-codes';
import {
  REQUEST_ID_HEADER,
  RequestContext,
  resolveRequestId,
} from './request-context';

interface Normalized {
  status: number;
  code: string;
  message: string;
  details?: readonly ErrorDetail[];
  retryAfterSeconds?: number;
}

/** Convierte cualquier excepción en el envelope del contrato. */
export function normalizeException(exception: unknown): Normalized {
  if (exception instanceof AppException) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      details: exception.details,
      retryAfterSeconds: exception.retryAfterSeconds,
    };
  }
  if (exception instanceof DateTimePolicyError) {
    return {
      status: 400,
      code: 'VALIDATION_FAILED',
      message: ERROR_CATALOG.VALIDATION_FAILED.message,
      details: [{ issue: exception.code.toLowerCase() }],
    };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code = codeForStatus(status);
    // Mensaje del catálogo, nunca el de la excepción (p. ej. "Cannot GET /ruta").
    return { status, code, message: ERROR_CATALOG[code].message };
  }
  // Errores de body-parser de Express (JSON inválido, cuerpo muy grande...).
  const status = httpStatusOf(exception);
  if (status !== undefined && status >= 400 && status < 500) {
    const code = codeForStatus(status);
    return { status, code, message: ERROR_CATALOG[code].message };
  }
  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: ERROR_CATALOG.INTERNAL_ERROR.message,
  };
}

function httpStatusOf(exception: unknown): number | undefined {
  if (exception === null || typeof exception !== 'object') return undefined;
  const candidate =
    (exception as { status?: unknown }).status ??
    (exception as { statusCode?: unknown }).statusCode;
  return typeof candidate === 'number' && Number.isInteger(candidate)
    ? candidate
    : undefined;
}

/**
 * Filtro global: toda respuesta 4xx/5xx usa `{ error: { code, message,
 * details?, requestId } }` y lleva `X-Request-Id`. Los 5xx se registran como
 * error con su causa; el cliente solo recibe el mensaje genérico.
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  constructor(private readonly logger: LoggerService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') throw exception;
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const requestId =
      RequestContext.requestId() ??
      resolveRequestId(request.headers?.['x-request-id']);
    const normalized = normalizeException(exception);

    const logEntry = {
      msg: 'request failed',
      status: normalized.status,
      code: normalized.code,
      method: request.method,
      path: request.path,
    };
    if (normalized.status >= 500) {
      this.logger.error({ ...logEntry, err: exception }, 'HttpErrorFilter');
    } else {
      // El log de acceso ya registra el 4xx; aquí solo el código, en debug.
      this.logger.debug?.(logEntry, 'HttpErrorFilter');
    }

    if (response.headersSent) return;

    const body: ErrorEnvelope = {
      error: {
        code: normalized.code,
        message: normalized.message,
        ...(normalized.details?.length ? { details: normalized.details } : {}),
        requestId,
      },
    };
    response.setHeader(REQUEST_ID_HEADER, requestId);
    if (normalized.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', String(normalized.retryAfterSeconds));
    }
    response.status(normalized.status).json(body);
  }
}
