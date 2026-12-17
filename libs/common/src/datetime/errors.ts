export type DateTimeErrorCode =
  | 'INVALID_INSTANT'
  | 'INVALID_CIVIL_DATE'
  | 'INVALID_CIVIL_TIME'
  | 'INVALID_TIME_ZONE'
  | 'NONEXISTENT_LOCAL_TIME'
  | 'AMBIGUOUS_LOCAL_TIME';

/**
 * Error de política de fechas. El mensaje describe la regla incumplida y no
 * repite el valor recibido (puede venir de la petición del cliente).
 * BE-01-004 lo mapea al envelope de error del contrato.
 */
export class DateTimePolicyError extends Error {
  constructor(
    readonly code: DateTimeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DateTimePolicyError';
  }
}
