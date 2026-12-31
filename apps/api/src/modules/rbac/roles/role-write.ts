import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { roleNameKey } from '../domain/role-name';
import type { RoleNaming } from './role.repository';

export const toNaming = (name: string): RoleNaming => ({
  name,
  nameKey: roleNameKey(name),
});

/** Nombre duplicado en el tenant (contracts/API.md §11.4). */
export const nameTaken = (): AppException =>
  new AppException('CONFLICT', {
    details: [{ field: 'name', issue: 'duplicate' }],
  });

/**
 * Tenant en el que se escribe. `RoleGrantAuthorizer` ya deniega un contexto de
 * plataforma; esto evita que una escritura llegue sin tenant al repositorio.
 */
export function tenantIdOf({ tenantId }: AuthorizationContext): string {
  if (tenantId === null) throw new AppException('FORBIDDEN');
  return tenantId;
}
