import { AppException } from '@app/common';
import type {
  AuthorizationContext,
  AuthorizationIdentity,
} from './authorization-context';
import {
  copyCompanyAccess,
  copyStringList,
  isAuthorizationContext,
  isContextRole,
  isId,
  permissionScopesIn,
} from './has-permissions';
import type { PermissionCatalog } from './permission-catalog';
import type {
  RoleAssignmentRecord,
  RoleRecord,
} from './role-read.repositories';

/**
 * Lanza `FORBIDDEN` si la identidad no cumple su tipo en ejecución, también si
 * está restringida a empresas y no tiene ninguna (contracts/API.md §11.5).
 */
export function assertAuthorizationIdentity(
  identity: AuthorizationIdentity,
): void {
  if (
    !isId(identity.membershipId) ||
    !isAuthorizationContext({ ...identity, roles: [], permissions: [] })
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
 * `roles` lleva, ordenados por id y sin repetir, los que aportan al menos un permiso efectivo.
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
  const { userId, membershipId, scope, tenantId } = identity;
  const access = copyCompanyAccess(identity.companyAccess);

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
  // Se parte del catálogo, ya ordenado: lo que no esté en él no puede salir.
  const available = catalog
    .list(permissionScopesIn(scope))
    .map(({ key }) => key);
  const contributing = roles
    .filter(
      (role) =>
        isContextRole(role) &&
        role.active === true &&
        role.scope === roleScope &&
        role.tenantId === tenantId &&
        assigned.has(role.id),
    )
    .map(({ id, name, type, permissionKeys }) => {
      const keys = new Set(copyStringList(permissionKeys));
      return {
        role: { id, name, type },
        keys: available.filter((key) => keys.has(key)),
      };
    })
    .filter(({ keys }) => keys.length > 0);
  const granted = new Set(contributing.flatMap(({ keys }) => keys));

  const context: unknown = {
    userId,
    scope,
    tenantId,
    companyAccess:
      access?.kind === 'restricted'
        ? {
            kind: access.kind,
            companyIds: [...new Set(access.companyIds)].sort(),
          }
        : access,
    // Por id: el puerto podría devolver el mismo rol más de una vez.
    roles: [
      ...new Map(contributing.map(({ role }) => [role.id, role])).values(),
    ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    permissions: available.filter((key) => granted.has(key)),
  };
  if (!isAuthorizationContext(context)) throw new AppException('FORBIDDEN');
  return context;
}
