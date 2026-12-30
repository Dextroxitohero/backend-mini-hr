import type { PermissionDefinition } from './permission';

/**
 * Permisos de 05-rbac (contracts/API.md §11.2 y §11.4). Los roles de
 * plataforma son de solo lectura: no existen `platform-roles:create` ni
 * `platform-roles:update` (D-9).
 */
export const RBAC_PERMISSIONS: readonly PermissionDefinition[] = [
  { key: 'roles:read', scope: 'tenant', description: 'Ver roles del tenant' },
  {
    key: 'roles:create',
    scope: 'tenant',
    description: 'Crear roles personalizados del tenant',
  },
  {
    key: 'roles:update',
    scope: 'tenant',
    description: 'Editar roles personalizados del tenant y sus permisos',
  },
  {
    key: 'roles:delete',
    scope: 'tenant',
    description: 'Eliminar roles personalizados del tenant',
  },
  {
    key: 'permissions:read',
    scope: 'tenant',
    description: 'Ver el catálogo de permisos asignables en el tenant',
  },
  {
    key: 'role-assignments:read',
    scope: 'tenant',
    description: 'Ver los roles asignados a membresías del tenant',
  },
  {
    key: 'role-assignments:create',
    scope: 'tenant',
    description: 'Asignar roles a membresías del tenant',
  },
  {
    key: 'role-assignments:delete',
    scope: 'tenant',
    description: 'Revocar roles de membresías del tenant',
  },
  {
    key: 'audit:read',
    scope: 'tenant',
    description: 'Ver los eventos de auditoría del tenant',
  },
  {
    key: 'platform-roles:read',
    scope: 'platform',
    description: 'Ver roles de plataforma',
  },
  {
    key: 'platform-permissions:read',
    scope: 'platform',
    description: 'Ver el catálogo de permisos de plataforma',
  },
];
