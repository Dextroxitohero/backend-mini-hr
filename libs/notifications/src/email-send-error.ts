import { sanitizeError } from '@app/queue';

export type EmailSendErrorKind = 'retryable' | 'permanent';

/** Única fuente de la clasificación y del texto de cada error. */
const ERRORS = {
  network: ['retryable', 'Fallo de red al llamar al proveedor de correo'],
  timeout: ['retryable', 'El proveedor de correo no respondió a tiempo'],
  rate_limited: ['retryable', 'El proveedor de correo limitó los envíos'],
  // Tarda horas o días en renovarse: los reintentos del job no llegarían.
  quota_exceeded: [
    'permanent',
    'Se agotó la cuota de envíos del proveedor de correo',
  ],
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
  invalid_job: ['permanent', 'Los datos del job de correo no son válidos'],
  expired: ['permanent', 'El correo caducó antes de enviarse'],
  not_replayable: [
    'permanent',
    'El job de correo ya no conserva los datos necesarios',
  ],
  template_unavailable: ['permanent', 'La plantilla de correo no existe'],
  render_failed: ['permanent', 'No se pudo generar el correo'],
  unexpected: ['retryable', 'Error inesperado al enviar el correo'],
} as const satisfies Record<string, readonly [EmailSendErrorKind, string]>;

export type EmailSendErrorCode = keyof typeof ERRORS;

/** Cuota del proveedor que se agotó. */
export type EmailQuota = 'daily' | 'monthly';

export interface EmailSendErrorDetails {
  /** Estado HTTP del proveedor, si respondió. */
  readonly status?: number;
  /** Código técnico (p. ej. `ECONNRESET`); nunca texto libre del proveedor. */
  readonly reason?: string;
  /** Solo con `quota_exceeded`. */
  readonly quota?: EmailQuota;
}

/**
 * Fallo de envío. No lleva `cause` ni el mensaje original: el del proveedor
 * puede citar al destinatario, y el de `fetch`, una cabecera con la clave.
 * El mensaje empieza por `code`: es lo que BullMQ y la DLQ guardan como motivo.
 */
export class EmailSendError extends Error {
  readonly kind: EmailSendErrorKind;
  readonly status?: number;
  readonly quota?: EmailQuota;

  constructor(
    readonly code: EmailSendErrorCode,
    details: EmailSendErrorDetails = {},
  ) {
    const [kind, text] = ERRORS[code];
    const extra = [
      details.status === undefined ? undefined : `HTTP ${details.status}`,
      details.quota,
      details.reason,
    ].filter((part) => part !== undefined);
    const suffix = extra.length > 0 ? ` (${extra.join(', ')})` : '';
    super(sanitizeError(new Error(`${code}: ${text}${suffix}`)).failedReason);
    this.name = 'EmailSendError';
    this.kind = kind;
    this.status = details.status;
    this.quota = details.quota;
  }

  get retryable(): boolean {
    return this.kind === 'retryable';
  }
}
