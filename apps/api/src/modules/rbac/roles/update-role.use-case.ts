import { Injectable } from '@nestjs/common';
import { AuditSink } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { recordRoleAudit } from '../record-role-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import type { UpdateRoleInput } from './role-input';
import {
  nameTaken,
  roleFieldChanges,
  tenantIdOf,
  toNaming,
} from './role-write';
import { RoleRepository } from './role.repository';
import type { RoleDetail } from './role.repository';

/** Cambia el nombre o la descripción de un rol `custom`, no sus permisos. */
@Injectable()
export class UpdateRoleUseCase {
  constructor(
    private readonly roles: RoleRepository,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    roleId: string,
    { name, description }: UpdateRoleInput,
  ): Promise<RoleDetail> {
    const role = await this.roles.findById(context.tenantId, roleId);
    if (!role) throw new AppException('NOT_FOUND');
    // También es la segunda barrera de tenant, y audita si falla.
    this.grants.assertCanMutateRole(context, role, 'role.update');
    // Un cuerpo `{}` no cambia nada: ni `updatedAt` ni la auditoría.
    if (name === undefined && description === undefined) return role;

    const result = await this.roles.update(tenantIdOf(context), role.id, {
      ...(name !== undefined && { naming: toNaming(name) }),
      ...(description !== undefined && { description }),
    });
    if (result.status !== 'updated') {
      // `not_found`: otra petición lo eliminó después de leerlo.
      throw result.status === 'name_taken'
        ? nameTaken()
        : new AppException('NOT_FOUND');
    }
    recordRoleAudit(this.audit, context, {
      action: 'role.update',
      resourceType: 'role',
      resourceId: role.id,
      // Vacía si el `PATCH` repitió los valores que ya tenía.
      changes: roleFieldChanges(role, { name, description }),
    });
    return result.role;
  }
}
