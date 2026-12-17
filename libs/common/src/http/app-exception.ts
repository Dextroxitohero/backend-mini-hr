import { HttpException } from '@nestjs/common';
import { ERROR_CATALOG, ERROR_CODE_FORMAT } from './error-codes';
import type { BaseErrorCode } from './error-codes';

export type ErrorDetail = Readonly<Record<string, unknown>>;

export interface ErrorEnvelope {
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly details?: readonly ErrorDetail[];
    readonly requestId: string;
  };
}

export interface AppExceptionOptions {
  /** Mensaje seguro para el usuario; por defecto el del catálogo. */
  readonly message?: string;
  readonly details?: readonly ErrorDetail[];
  /** Estado HTTP; obligatorio para códigos de módulo fuera del catálogo base. */
  readonly status?: number;
  /** Segundos para `Retry-After` (429/503). */
  readonly retryAfterSeconds?: number;
  /** Causa interna: se registra en logs, nunca se envía al cliente. */
  readonly cause?: unknown;
}

/**
 * Error de aplicación con código estable del contrato. Úsalo en lugar de las
 * excepciones HTTP genéricas de Nest para controlar `code`, `message` y
 * `details`.
 */
export class AppException extends HttpException {
  readonly code: string;
  readonly details?: readonly ErrorDetail[];
  readonly retryAfterSeconds?: number;

  constructor(code: BaseErrorCode, options?: AppExceptionOptions);
  constructor(
    code: string,
    options: AppExceptionOptions & { status: number; message: string },
  );
  constructor(code: string, options: AppExceptionOptions = {}) {
    if (!ERROR_CODE_FORMAT.test(code)) {
      throw new Error('El código de error debe ser UPPER_SNAKE_CASE');
    }
    const base = (
      ERROR_CATALOG as Record<
        string,
        { status: number; message: string } | undefined
      >
    )[code];
    const status = options.status ?? base?.status;
    const message = options.message ?? base?.message;
    if (status === undefined || message === undefined) {
      throw new Error('Un código de módulo requiere status y message');
    }
    super(message, status, { cause: options.cause });
    this.code = code;
    this.details = options.details;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}
