import { AppException } from '@app/common';
import type {
  AuthorizationContext,
  AuthorizationIdentity,
} from './authorization-context';
import {
  copyStringList,
  isAuthorizationContext,
  isId,
  permissionScopesIn,
} from './has-permissions';
import type { PermissionCatalog } from './permission-catalog';
import type {
  RoleAssignmentRecord,
  RoleRecord,
} from './role-read.repositories';

/** Lanza `FORBIDDEN` si la identidad no cumple su tipo en ejecución. */
export function assertAuthorizationIdentity(
  identity: AuthorizationIdentity,
): void {
  if (
    !isId(identity.membershipId) ||
    !isAuthorizationContext({ ...identity, permissions: [] })
  ) {
    throw new AppException('FORBIDDEN');
  }
}

/**
 * Contexto con los permisos efectivos: la unión de los roles activos asignados
 * a la membresía, del mismo ámbito y tenant que la identidad. Se descartan las
 * claves que no están en el catálogo y las de un ámbito que no vale en el
 * contexto. Los permisos salen sin duplicados y ordenados por clave.
 *
 * Función pura: no modifica las entradas ni confía en que ya vengan filtradas.
 */
export function resolveEffectivePermissions(
  identity: AuthorizationIdentity,
  roles: readonly RoleRecord[],
  assignments: readonly RoleAssignmentRecord[],
  catalog: PermissionCatalog,
): AuthorizationContext {
  assertAuthorizationIdentity(identity);
  const { userId, membershipId, scope, tenantId, companyIds } = identity;

  const assigned = new Set(
    assignments
      .filter(
        (assignment) =>
          assignment.membershipId === membershipId &&
          assignment.tenantId === tenantId,
      )
      .map(({ roleId }) => roleId),
  );
  // Los roles son de plataforma o de tenant; `self` usa los de tenant.
  const roleScope = scope === 'platform' ? 'platform' : 'tenant';
  const granted = new Set(
    roles
      .filter(
        (role) =>
          role.active === true &&
          role.scope === roleScope &&
          role.tenantId === tenantId &&
          assigned.has(role.id),
      )
      .flatMap(({ permissionKeys }) => copyStringList(permissionKeys) ?? []),
  );

  const context: unknown = {
    userId,
    scope,
    tenantId,
    companyIds: [...new Set(companyIds)].sort(),
    // Se parte del catálogo, ya ordenado: lo que no esté en él no puede salir.
    permissions: catalog
      .list(permissionScopesIn(scope))
      .map(({ key }) => key)
      .filter((key) => granted.has(key)),
  };
  if (!isAuthorizationContext(context)) throw new AppException('FORBIDDEN');
  return context;
}
