import { Injectable } from '@nestjs/common';
import { AuditSink } from '@app/audit';
import type { AuthorizationContext } from '@app/authz';
import { recordRoleAudit } from '../record-role-audit';
import { RoleGrantAuthorizer } from '../role-grant.authorizer';
import type { CreateRoleInput } from './role-input';
import { nameTaken, tenantIdOf, toNaming } from './role-write';
import { RoleRepository } from './role.repository';
import type { RoleDetail } from './role.repository';

/** Crea un rol `custom` en el tenant del actor. */
@Injectable()
export class CreateRoleUseCase {
  constructor(
    private readonly roles: RoleRepository,
    private readonly grants: RoleGrantAuthorizer,
    private readonly audit: AuditSink,
  ) {}

  async execute(
    context: AuthorizationContext,
    { name, description, permissionKeys }: CreateRoleInput,
  ): Promise<RoleDetail> {
    this.grants.assertCanCreateRole(context, {
      scope: 'tenant',
      permissionKeys,
    });
    const result = await this.roles.create(tenantIdOf(context), {
      ...toNaming(name),
      description,
      permissionKeys,
    });
    if (result.status === 'name_taken') throw nameTaken();
    recordRoleAudit(this.audit, context, {
      action: 'role.create',
      resourceType: 'role',
      resourceId: result.role.id,
    });
    return result.role;
  }
}
