import type { AuthorizationContext, PermissionScope } from '@app/authz';
import { AppException } from '@app/common';

interface CatalogAccess {
  readonly requiredPermission: string;
  /** Ámbitos asignables en el contexto activo (contracts/API.md §11.2). */
  readonly visibleScopes: readonly PermissionScope[];
}

/** Un contexto `self` no administra permisos: no tiene acceso al catálogo. */
const ACCESS_BY_CONTEXT: ReadonlyMap<
  AuthorizationContext['scope'],
  CatalogAccess
> = new Map<AuthorizationContext['scope'], CatalogAccess>([
  [
    'platform',
    {
      requiredPermission: 'platform-permissions:read',
      visibleScopes: ['platform'],
    },
  ],
  [
    'tenant',
    {
      requiredPermission: 'permissions:read',
      visibleScopes: ['tenant', 'company', 'self'],
    },
  ],
]);

/** Una lista con algún elemento que no sea `string` no concede nada. */
function hasPermission(permissions: unknown, required: string): boolean {
  return (
    Array.isArray(permissions) &&
    permissions.every((key) => typeof key === 'string') &&
    permissions.includes(required)
  );
}

/**
 * Comprueba el acceso al catálogo y devuelve los ámbitos visibles: sin
 * contexto, 401; con un ámbito desconocido o sin su permiso, 403.
 *
 * TODO(BE-05-003): sustituir la comprobación por el guard y el decorator de
 * permisos; aquí debe quedar solo la elección de ámbitos visibles.
 */
export function authorizePermissionCatalog(
  context: AuthorizationContext | null,
): readonly PermissionScope[] {
  if (!context) throw new AppException('UNAUTHENTICATED');
  const access = ACCESS_BY_CONTEXT.get(context.scope);
  if (
    !access ||
    !hasPermission(context.permissions, access.requiredPermission)
  ) {
    throw new AppException('FORBIDDEN');
  }
  return access.visibleScopes;
}
