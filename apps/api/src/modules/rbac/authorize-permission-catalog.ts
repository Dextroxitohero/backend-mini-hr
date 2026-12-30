import type { AuthorizationContext, PermissionScope } from '@app/authz';
import { AppException } from '@app/common';

interface CatalogAccess {
  readonly requiredPermission: string;
  /** Ámbitos asignables en el contexto activo (contracts/API.md §11.2). */
  readonly visibleScopes: readonly PermissionScope[];
}

/** Un contexto `self` no administra permisos: no tiene acceso al catálogo. */
const ACCESS_BY_CONTEXT: Record<
  AuthorizationContext['scope'],
  CatalogAccess | null
> = {
  platform: {
    requiredPermission: 'platform-permissions:read',
    visibleScopes: ['platform'],
  },
  tenant: {
    requiredPermission: 'permissions:read',
    visibleScopes: ['tenant', 'company', 'self'],
  },
  self: null,
};

/**
 * Comprueba el acceso al catálogo y devuelve los ámbitos visibles: sin
 * contexto, 401; sin el permiso del ámbito activo, 403.
 *
 * TODO(BE-05-003): sustituir la comprobación por el guard y el decorator de
 * permisos; aquí debe quedar solo la elección de ámbitos visibles.
 */
export function authorizePermissionCatalog(
  context: AuthorizationContext | null,
): readonly PermissionScope[] {
  if (!context) throw new AppException('UNAUTHENTICATED');
  const access = ACCESS_BY_CONTEXT[context.scope];
  if (!access || !context.permissions.includes(access.requiredPermission)) {
    throw new AppException('FORBIDDEN');
  }
  return access.visibleScopes;
}
