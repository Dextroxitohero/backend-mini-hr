import { sanitizeError } from '@app/queue';

export type EmailSendErrorKind = 'retryable' | 'permanent';

/** Única fuente de la clasificación y del texto de cada error. */
const ERRORS = {
  network: ['retryable', 'Fallo de red al llamar al proveedor de correo'],
  timeout: ['retryable', 'El proveedor de correo no respondió a tiempo'],
  rate_limited: ['retryable', 'El proveedor de correo limitó los envíos'],
  provider_unavailable: [
    'retryable',
    'El proveedor de correo no está disponible',
  ],
  in_progress: ['retryable', 'Otro envío con la misma clave sigue en curso'],
  invalid_response: [
    'retryable',
    'Respuesta del proveedor de correo no válida',
  ],
  configuration: [
    'permanent',
    'El proveedor de correo rechazó la configuración',
  ],
  rejected: ['permanent', 'El proveedor de correo rechazó el mensaje'],
  invalid_recipient: ['permanent', 'El destinatario del correo no es válido'],
  invalid_message: ['permanent', 'El mensaje de correo no es válido'],
} as const satisfies Record<string, readonly [EmailSendErrorKind, string]>;

export type EmailSendErrorCode = keyof typeof ERRORS;

export interface EmailSendErrorDetails {
  /** Estado HTTP del proveedor, si respondió. */
  readonly status?: number;
  /** Código técnico (p. ej. `ECONNRESET`); nunca texto libre del proveedor. */
  readonly reason?: string;
}

/**
 * Fallo de envío. No lleva `cause` ni el mensaje original: el del proveedor
 * puede citar al destinatario, y el de `fetch`, una cabecera con la clave.
 */
export class EmailSendError extends Error {
  readonly kind: EmailSendErrorKind;
  readonly status?: number;

  constructor(
    readonly code: EmailSendErrorCode,
    details: EmailSendErrorDetails = {},
  ) {
    const [kind, text] = ERRORS[code];
    const extra = [
      details.status === undefined ? undefined : `HTTP ${details.status}`,
      details.reason,
    ].filter((part) => part !== undefined);
    const message = extra.length > 0 ? `${text} (${extra.join(', ')})` : text;
    super(sanitizeError(new Error(message)).failedReason);
    this.name = 'EmailSendError';
    this.kind = kind;
    this.status = details.status;
  }

  get retryable(): boolean {
    return this.kind === 'retryable';
  }
}
