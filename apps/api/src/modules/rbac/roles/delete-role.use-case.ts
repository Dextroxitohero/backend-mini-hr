import { Injectable } from '@nestjs/common';
import type { AuthorizationContext } from '@app/authz';
import { AppException } from '@app/common';
import { AuditSink } from '../audit/audit-sink';
import { recordAudit } from '../audit/record-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import { tenantIdOf } from './role-write';
import { RoleRepository, RoleUsageRepository } from './role.repository';

/** Elimina un rol `custom` sin asignaciones. */
@Injectable()
export class DeleteRoleUseCase {
  constructor(
    private readonly roles: RoleRepository,
    private readonly usage: RoleUsageRepository,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  async execute(context: AuthorizationContext, roleId: string): Promise<void> {
    const role = await this.roles.findById(context.tenantId, roleId);
    if (!role) throw new AppException('NOT_FOUND');
    // También es la segunda barrera de tenant, y audita si falla.
    this.grants.assertCanMutateRole(context, role, 'role.delete');

    const tenantId = tenantIdOf(context);
    const inUse = await this.usage.hasAssignments(tenantId, role.id);
    this.grants.assertRoleNotInUse(context, role, inUse);
    const result = await this.roles.delete(tenantId, role.id);
    // Otra petición lo asignó o lo eliminó después de leerlo.
    this.grants.assertRoleNotInUse(context, role, result === 'in_use');
    if (result === 'not_found') throw new AppException('NOT_FOUND');
    recordAudit(this.audit, context, {
      action: 'role.delete',
      resourceType: 'role',
      resourceId: role.id,
    });
  }
}
