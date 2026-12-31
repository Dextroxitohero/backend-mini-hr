import type { PermissionDefinition } from '@app/authz';

/**
 * Permisos de 07-notifications (contracts/API.md §12.4). Las preferencias
 * propias solo exigen sesión.
 */
export const NOTIFICATIONS_PERMISSIONS: readonly PermissionDefinition[] = [
  {
    key: 'notifications:read',
    scope: 'tenant',
    description: 'Ver historial y estado de notificaciones',
  },
  {
    key: 'notifications:retry',
    scope: 'tenant',
    description: 'Reintentar notificaciones fallidas',
  },
];
