/**
 * Códigos base del envelope de error (contracts/API.md §5, borrador v0).
 * Los mensajes son genéricos y seguros para mostrar: no incluyen trazas,
 * rutas internas, SQL ni datos de la petición.
 */
export const ERROR_CATALOG = {
  BAD_REQUEST: { status: 400, message: 'La solicitud está mal formada.' },
  VALIDATION_FAILED: {
    status: 400,
    message: 'La solicitud contiene campos inválidos.',
  },
  UNAUTHENTICATED: { status: 401, message: 'Se requiere una sesión válida.' },
  FORBIDDEN: {
    status: 403,
    message: 'No tienes permiso para realizar esta acción.',
  },
  NOT_FOUND: { status: 404, message: 'El recurso no existe.' },
  CONFLICT: {
    status: 409,
    message: 'La solicitud entra en conflicto con el estado actual.',
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    message: 'El cuerpo de la solicitud excede el límite permitido.',
  },
  UNSUPPORTED_MEDIA_TYPE: {
    status: 415,
    message: 'El tipo de contenido no está soportado.',
  },
  BUSINESS_RULE_VIOLATION: {
    status: 422,
    message: 'La operación incumple una regla de negocio.',
  },
  RATE_LIMITED: {
    status: 429,
    message: 'Demasiadas solicitudes. Intenta más tarde.',
  },
  INTERNAL_ERROR: { status: 500, message: 'Ocurrió un error inesperado.' },
  UPSTREAM_ERROR: {
    status: 502,
    message: 'El servicio interno no respondió correctamente.',
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    message: 'El servicio no está disponible temporalmente.',
  },
} as const satisfies Record<string, { status: number; message: string }>;

export type BaseErrorCode = keyof typeof ERROR_CATALOG;

/** Códigos propios de módulo: UPPER_SNAKE_CASE (p. ej. TENANT_SUSPENDED). */
export const ERROR_CODE_FORMAT = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/** Código base por estado HTTP, para excepciones que no traen código propio. */
export function codeForStatus(status: number): BaseErrorCode {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
    case 405:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 415:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case 422:
      return 'BUSINESS_RULE_VIOLATION';
    case 429:
      return 'RATE_LIMITED';
    case 502:
      return 'UPSTREAM_ERROR';
    case 503:
      return 'SERVICE_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST';
  }
}
