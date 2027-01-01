import type { AuditChange } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { roleNameKey } from '../domain/role-name';
import type { UpdateRoleInput } from './role-input';
import type { RoleDetail, RoleNaming } from './role.repository';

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

/** Campos de `current` que cambia un `PATCH`, sin sus valores (12-audit, regla 2). */
export function roleFieldChanges(
  current: Pick<RoleDetail, 'name' | 'description'>,
  { name, description }: UpdateRoleInput,
): AuditChange[] {
  const changes: AuditChange[] = [];
  if (name !== undefined && name !== current.name) {
    changes.push({ field: 'name', change: 'updated' });
  }
  if (description !== undefined && description !== current.description) {
    const change =
      description === null
        ? 'unset'
        : current.description === null
          ? 'set'
          : 'updated';
    changes.push({ field: 'description', change });
  }
  return changes;
}
