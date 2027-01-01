import type { AuthorizationContext, PermissionDefinition } from '@app/authz';

/**
 * Permisos que registra 12-audit (contracts/API.md §13.4). `audit:read` no está
 * aquí porque ya es de `RBAC_PERMISSIONS`: repetirlo impediría arrancar.
 */
export const AUDIT_PERMISSIONS: readonly PermissionDefinition[] = [
  {
    key: 'audit:export',
    scope: 'tenant',
    description: 'Exportar bitácora de auditoría',
  },
  {
    key: 'platform-audit:read',
    scope: 'platform',
    description: 'Ver auditoría de plataforma',
  },
  {
    key: 'platform-audit:export',
    scope: 'platform',
    description: 'Exportar auditoría de plataforma',
  },
];

/** Permiso de cada operación según el ámbito activo; en `self`, ninguno. */
export const READ_AUDIT = {
  tenant: 'audit:read',
  platform: 'platform-audit:read',
} as const;

export const EXPORT_AUDIT = {
  tenant: 'audit:export',
  platform: 'platform-audit:export',
} as const;

export const permissionIn = (
  { tenantId }: AuthorizationContext,
  permissions: typeof READ_AUDIT | typeof EXPORT_AUDIT,
): string => (tenantId === null ? permissions.platform : permissions.tenant);
