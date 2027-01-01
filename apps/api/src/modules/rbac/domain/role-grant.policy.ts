import type { AuditChange } from '@app/audit';
import {
  copyCompanyAccess,
  copyStringList,
  hasPermissions,
  isAuthorizationContext,
  isId,
} from '@app/authz';
import type {
  AuthorizationContext,
  CompanyAccess,
  PermissionCatalog,
  RoleRecord,
} from '@app/authz';
import type { RbacErrorCode } from './rbac-errors';

/** Código de error con el que se responde a cada motivo de denegación. */
export const DENIAL_CODES = {
  /** Contexto o datos que no cumplen su tipo en ejecución. */
  invalid_input: 'FORBIDDEN',
  /** Los roles solo se gestionan desde un contexto de tenant. */
  actor_scope_not_allowed: 'FORBIDDEN',
  /** Los roles de plataforma son de solo lectura (contracts/API.md §11.4). */
  platform_role_read_only: 'FORBIDDEN',
  /** El rol o la membresía son de otro tenant (§5). */
  out_of_scope: 'NOT_FOUND',
  /** Un rol de sistema no se toca, tenga o no el actor sus permisos. */
  system_role_immutable: 'RBAC_SYSTEM_ROLE_IMMUTABLE',
  unknown_permission: 'RBAC_UNKNOWN_PERMISSION',
  platform_permission_in_tenant_role: 'RBAC_PRIVILEGE_ESCALATION',
  permission_not_held: 'RBAC_PRIVILEGE_ESCALATION',
  platform_role_self_assignment: 'RBAC_PRIVILEGE_ESCALATION',
  /** Un actor restringido a empresas no crea, edita ni elimina roles. */
  company_restricted_actor: 'RBAC_PRIVILEGE_ESCALATION',
  /** Membresía fuera de las empresas del actor: no se revela (§11.5). */
  company_not_held: 'NOT_FOUND',
  scope_mismatch: 'RBAC_SCOPE_MISMATCH',
  /** La revocación dejaría al tenant sin ningún administrador activo. */
  last_administrator: 'RBAC_LAST_ADMIN',
  /** El rol que se quiere eliminar tiene asignaciones. */
  role_in_use: 'RBAC_ROLE_IN_USE',
} as const satisfies Record<string, RbacErrorCode | 'FORBIDDEN' | 'NOT_FOUND'>;

export type DenialReason = keyof typeof DENIAL_CODES;

export interface GrantDenial {
  readonly reason: DenialReason;
  /** Solo con `unknown_permission`: claves fuera del catálogo, sin repetir. */
  readonly unknownKeys?: readonly string[];
}

/** Rol que se quiere crear; su tenant es siempre el del actor. */
export interface NewRole {
  readonly scope: RoleRecord['scope'];
  readonly permissionKeys: readonly string[];
}

/** Rol existente, leído del repositorio, que se quiere modificar. */
export type TargetRole = Pick<RoleRecord, 'id' | 'scope' | 'tenantId' | 'type'>;

/** `TargetRole` con sus permisos vigentes. */
export type GrantableRole = TargetRole & Pick<RoleRecord, 'permissionKeys'>;

/** Membresía, leída del repositorio, que recibe o pierde un rol. */
export interface TargetMembership {
  readonly membershipId: string;
  readonly userId: string;
  /** `null` solo en una membresía de plataforma. */
  readonly tenantId: string | null;
  readonly companyAccess: CompanyAccess;
}

/*
 * Reglas 2 a 6 de 05-rbac. Funciones puras: devuelven el motivo por el que
 * se deniega la operación, o `undefined` si se permite, y no modifican sus
 * entradas. No sustituyen al permiso de la ruta (`@RequirePermissions`).
 *
 * Los casos de uso no las llaman directamente: usan `RoleGrantAuthorizer`, que
 * lanza el error y audita la denegación.
 */

/** Crear un rol: todas sus claves cuentan como añadidas. */
export function checkRoleCreation(
  actor: AuthorizationContext,
  role: NewRole,
  catalog: PermissionCatalog,
): GrantDenial | undefined {
  return (
    checkRoleManagement(actor, role.scope) ??
    checkUnrestricted(actor) ??
    checkContent(actor, [], role.permissionKeys, catalog)
  );
}

/** Editar o eliminar un rol, sin cambiar sus permisos. */
export function checkRoleMutation(
  actor: AuthorizationContext,
  role: TargetRole,
): GrantDenial | undefined {
  return (
    checkTenantRole(actor, role) ??
    checkCustomRole(role) ??
    checkUnrestricted(actor)
  );
}

/**
 * Sustituir los permisos de un rol por `next`. Conservar o quitar claves que el
 * actor no tiene no es escalamiento (contracts/API.md §11.4).
 */
export function checkRolePermissionsChange(
  actor: AuthorizationContext,
  role: GrantableRole,
  next: readonly string[],
  catalog: PermissionCatalog,
): GrantDenial | undefined {
  return (
    checkRoleMutation(actor, role) ??
    checkContent(actor, role.permissionKeys, next, catalog)
  );
}

/**
 * Qué cambia al sustituir `current` por `next`, para la auditoría: si se añaden
 * o se quitan permisos, sin decir cuáles ni cuántos.
 */
export function permissionChanges(
  current: readonly string[],
  next: readonly string[],
): AuditChange[] {
  const changes: AuditChange[] = [];
  if (next.some((key) => !current.includes(key))) {
    changes.push({ field: 'permissions', change: 'added' });
  }
  if (current.some((key) => !next.includes(key))) {
    changes.push({ field: 'permissions', change: 'removed' });
  }
  return changes;
}

/** Asignar un rol a una membresía, sea la del actor o la de otro usuario. */
export function checkRoleAssignment(
  actor: AuthorizationContext,
  role: GrantableRole,
  membership: TargetMembership,
  catalog: PermissionCatalog,
): GrantDenial | undefined {
  // Primero la membresía: fuera de alcance, nada de lo demás debe revelarla.
  const outOfScope = checkMembershipScope(actor, membership);
  if (outOfScope) return outOfScope;
  // Después el tenant del rol: uno de plataforma tampoco se revela (§11.5).
  if (actor.scope !== 'platform' && role.tenantId !== actor.tenantId) {
    return deny('out_of_scope');
  }

  const keys = copyStringList(role.permissionKeys);
  if (
    !keys ||
    !isTenantOf(role.scope, role.tenantId) ||
    !isId(membership.userId)
  ) {
    return deny('invalid_input');
  }
  if (role.scope === 'platform' && membership.userId === actor.userId) {
    return deny('platform_role_self_assignment');
  }
  // Defensa en profundidad: ningún endpoint llega aquí mientras rija D-9 (§11.5).
  if ((role.scope === 'platform') !== (membership.tenantId === null)) {
    return deny('scope_mismatch');
  }
  // Tampoco se asignan roles de plataforma desde plataforma (D-9).
  if (actor.scope !== 'tenant') return deny('actor_scope_not_allowed');
  return holdsAll(actor, keys, catalog)
    ? undefined
    : deny('permission_not_held');
}

/**
 * Revocar un rol a una membresía. Quitar permisos no es otorgarlos: el actor no
 * necesita tener los del rol, pero sí alcanzar las empresas de la membresía.
 */
export function checkRoleRevocation(
  actor: AuthorizationContext,
  role: TargetRole,
  membership: TargetMembership,
): GrantDenial | undefined {
  return (
    checkMembershipScope(actor, membership) ?? checkTenantRole(actor, role)
  );
}

/**
 * `remaining`: administradores activos que quedarían en el tenant después de
 * revocar. Un recuento que no sea un número válido también deniega.
 */
export const checkAdministratorRemains = (
  remaining: number,
): GrantDenial | undefined =>
  remaining >= 1 ? undefined : deny('last_administrator');

/** Eliminar un rol exige saber que no tiene asignaciones; si no, deniega. */
export const checkRoleNotInUse = (inUse: boolean): GrantDenial | undefined =>
  inUse === false ? undefined : deny('role_in_use');

const deny = (reason: DenialReason): GrantDenial => ({ reason });

/** `true` si el ámbito es válido y el tenant le corresponde. */
const isTenantOf = (scope: unknown, tenantId: unknown): boolean =>
  scope === 'platform'
    ? tenantId === null
    : scope === 'tenant' && isId(tenantId);

function checkRoleManagement(
  actor: AuthorizationContext,
  roleScope: unknown,
): GrantDenial | undefined {
  if (!isAuthorizationContext(actor)) return deny('invalid_input');
  if (roleScope === 'platform') return deny('platform_role_read_only');
  if (roleScope !== 'tenant') return deny('invalid_input');
  return actor.scope === 'tenant' ? undefined : deny('actor_scope_not_allowed');
}

/**
 * El rol es del tenant del actor (404) y, después, de tenant y no de plataforma
 * (403). En ese orden, un rol de plataforma no se revela desde un tenant.
 */
function checkTenantRole(
  actor: AuthorizationContext,
  role: TargetRole,
): GrantDenial | undefined {
  if (!isAuthorizationContext(actor)) return deny('invalid_input');
  if (role.tenantId !== actor.tenantId) return deny('out_of_scope');
  return checkRoleManagement(actor, role.scope);
}

/** Solo se modifican los roles `custom` (regla 4). */
function checkCustomRole(role: TargetRole): GrantDenial | undefined {
  if (role.type === 'custom') return undefined;
  return deny(
    role.type === 'system' ? 'system_role_immutable' : 'invalid_input',
  );
}

/** Los roles valen en todo el tenant: exige un actor sin restricción (D-11). */
const checkUnrestricted = (
  actor: AuthorizationContext,
): GrantDenial | undefined =>
  actor.companyAccess.kind === 'unrestricted'
    ? undefined
    : deny('company_restricted_actor');

/** La membresía es del tenant del actor y está dentro de sus empresas. */
export function checkMembershipScope(
  actor: AuthorizationContext,
  membership: TargetMembership,
): GrantDenial | undefined {
  if (!isAuthorizationContext(actor)) return deny('invalid_input');
  if (membership.tenantId !== actor.tenantId) return deny('out_of_scope');
  return coversCompanies(actor, membership)
    ? undefined
    : deny('company_not_held');
}

/**
 * `true` si el actor no está restringido o si tiene todas las empresas de la
 * membresía (contracts/API.md §11.5, D-11). Para un actor restringido, una
 * membresía sin restricción, sin ninguna empresa o con datos fuera de tipo
 * queda fuera.
 */
function coversCompanies(
  actor: AuthorizationContext,
  membership: TargetMembership,
): boolean {
  const own = copyCompanyAccess(actor.companyAccess);
  if (own?.kind === 'unrestricted') return true;
  const target = copyCompanyAccess(membership.companyAccess);
  return (
    own?.kind === 'restricted' &&
    target?.kind === 'restricted' &&
    target.companyIds.every((id) => own.companyIds.includes(id))
  );
}

/** Valida el conjunto `next` completo y que el actor tenga lo que añade. */
function checkContent(
  actor: AuthorizationContext,
  current: readonly string[],
  next: readonly string[],
  catalog: PermissionCatalog,
): GrantDenial | undefined {
  const currentKeys = copyStringList(current);
  const nextKeys = copyStringList(next);
  if (!currentKeys || !nextKeys) return deny('invalid_input');

  const unknownKeys = [...new Set(nextKeys)].filter((key) => !catalog.has(key));
  if (unknownKeys.length > 0) {
    return { reason: 'unknown_permission', unknownKeys };
  }
  // También si el rol ya la tenía: un rol de tenant nunca puede incluirla.
  if (nextKeys.some((key) => catalog.get(key)?.scope === 'platform')) {
    return deny('platform_permission_in_tenant_role');
  }
  const added = nextKeys.filter((key) => !currentKeys.includes(key));
  return holdsAll(actor, added, catalog)
    ? undefined
    : deny('permission_not_held');
}

/** Una lista vacía se cumple: no otorga nada. */
const holdsAll = (
  actor: AuthorizationContext,
  keys: readonly string[],
  catalog: PermissionCatalog,
): boolean => keys.length === 0 || hasPermissions(actor, keys, catalog);
