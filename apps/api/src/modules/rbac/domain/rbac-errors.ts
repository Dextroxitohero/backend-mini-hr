import { AppException } from '@app/common';
import type { ErrorDetail } from '@app/common';

/**
 * Códigos propios de 05-rbac (contracts/API.md §11.3). Única definición: los
 * casos de uso los lanzan con {@link rbacException}. Los mensajes no dicen qué
 * permisos tiene el actor ni cuáles le faltan.
 */
export const RBAC_ERRORS = {
  RBAC_SYSTEM_ROLE_IMMUTABLE: {
    status: 422,
    message: 'Los roles del sistema no se pueden modificar.',
  },
  RBAC_PRIVILEGE_ESCALATION: {
    status: 422,
    message: 'No puedes otorgar permisos o roles fuera de tu alcance.',
  },
  RBAC_SCOPE_MISMATCH: {
    status: 422,
    message: 'El rol y la membresía no son del mismo ámbito.',
  },
  RBAC_UNKNOWN_PERMISSION: {
    status: 422,
    message: 'La solicitud incluye permisos que no existen.',
  },
  RBAC_LAST_ADMIN: {
    status: 409,
    message: 'El tenant debe conservar al menos un administrador activo.',
  },
  RBAC_ROLE_IN_USE: {
    status: 409,
    message: 'El rol tiene asignaciones activas.',
  },
} as const satisfies Record<
  `RBAC_${string}`,
  { status: number; message: string }
>;

export type RbacErrorCode = keyof typeof RBAC_ERRORS;

export function rbacException(
  code: RbacErrorCode,
  details?: readonly ErrorDetail[],
): AppException {
  return new AppException(code, { ...RBAC_ERRORS[code], details });
}
