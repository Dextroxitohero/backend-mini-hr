import { copyStringList } from '@app/authz';
import type { RoleRecord } from '@app/authz';

/** Permisos sin los que nadie puede gestionar los roles del tenant. */
const ADMINISTRATOR_PERMISSIONS = [
  'roles:update',
  'role-assignments:create',
  'role-assignments:delete',
] as const;

/** Lo que hace falta de un rol para saber si es administrador. */
export type AdministratorCandidate = Pick<
  RoleRecord,
  'scope' | 'type' | 'active' | 'permissionKeys'
>;

/**
 * Única definición de «rol administrador» (contracts/API.md §11.5), interina
 * hasta BE-05-001 y 04-users: rol de tenant, de sistema, activo y con los tres
 * permisos. Un rol `custom` nunca lo es, aunque los tenga.
 */
export function isAdministratorRole(role: AdministratorCandidate): boolean {
  const keys = copyStringList(role.permissionKeys);
  return (
    role.scope === 'tenant' &&
    role.type === 'system' &&
    role.active === true &&
    keys !== undefined &&
    ADMINISTRATOR_PERMISSIONS.every((key) => keys.includes(key))
  );
}
